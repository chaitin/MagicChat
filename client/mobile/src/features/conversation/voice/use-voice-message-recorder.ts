import { audioFocus, type AudioFocusLease } from "@/domain/audio/audio-focus";
import {
  AudioQuality,
  getRecordingPermissionsAsync,
  IOSOutputFormat,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioStream,
  type AudioStreamBuffer,
  type RecordingOptions,
} from "expo-audio";
import { File } from "expo-file-system";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";

import type { PreparedClientVoiceMessage } from "@/data/messages/message-upload";
import {
  decodeFloat32Mono,
  PCM16StreamEncoder,
} from "@/domain/audio/pcm-audio";
import { getVoiceRecordingFormat } from "@/domain/audio/voice-recording-format";
import { stopActiveVoicePlayback } from "@/features/conversation/voice/voice-message-player-state";
import type { SpeechAPI, SpeechStream } from "@/adapters/sdk/contracts";

export const VOICE_MESSAGE_MAX_BYTES = 1 * 1024 * 1024;
export const VOICE_MESSAGE_MAX_DURATION_MS = 60_000;

const VOICE_MESSAGE_MIN_DURATION_MS = 500;
const VOICE_TRANSCRIPT_GRACE_MS = 500;

const VOICE_RECORDING_FORMAT = getVoiceRecordingFormat(Platform.OS);

const VOICE_RECORDING_OPTIONS: RecordingOptions = {
  android: {
    audioEncoder: "aac",
    audioSource: "voice_communication",
    maxFileSize: VOICE_MESSAGE_MAX_BYTES,
    outputFormat: "mpeg4",
  },
  bitRate: Platform.OS === "ios" ? 64_000 : 24_000,
  directory: "cache",
  extension: VOICE_RECORDING_FORMAT.extension,
  ios: {
    audioQuality: AudioQuality.MEDIUM,
    outputFormat: IOSOutputFormat.MPEG4AAC,
  },
  numberOfChannels: 1,
  sampleRate: Platform.OS === "ios" ? 44_100 : 48_000,
  web: {
    bitsPerSecond: 24_000,
    mimeType: "audio/webm;codecs=opus",
  },
};

export type VoiceMessageRecorderStatus =
  | "idle"
  | "requesting"
  | "recording"
  | "processing"
  | "transcribing"
  | "recorded";

export function useVoiceMessageRecorder({
  speech,
  transcriptionEnabled = true,
  onTranscript,
  onError,
}: {
  transcriptionEnabled?: boolean;
  speech?: SpeechAPI;
  onTranscript?: (text: string) => void;
  onError?: (message: string) => void;
}) {
  const audioLeaseRef = useRef<AudioFocusLease | null>(null);
  const recorder = useAudioRecorder(VOICE_RECORDING_OPTIONS);
  const mountedRef = useRef(true);
  const operationVersionRef = useRef(0);
  const recorderStopRef = useRef<Promise<void> | null>(null);
  const recorderPreparationRef = useRef<Promise<boolean> | null>(null);
  const cancellingRef = useRef<Promise<void> | null>(null);
  const startedAtRef = useRef(0);
  const statusRef = useRef<VoiceMessageRecorderStatus>("idle");
  const stopRequestedRef = useRef(false);
  const maxDurationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const finishRef = useRef<
    ((file: PreparedClientVoiceMessage | null) => void) | null
  >(null);
  const pendingRecordingRef = useRef<PreparedClientVoiceMessage | null>(null);
  const stopRecordingRef = useRef<() => Promise<void>>(async () => undefined);
  const onTranscriptRef = useRef(onTranscript);
  const onErrorRef = useRef(onError);
  const finalTranscriptRef = useRef("");
  const asrClientRef = useRef<SpeechStream | null>(null);
  const asrCompletionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const voiceDeadlineRef = useRef(0);
  const asrPendingRef = useRef(false);
  const asrReadyRef = useRef(false);
  const asrCommitRequestedRef = useRef(false);
  const pcmEncoderRef = useRef<PCM16StreamEncoder | null>(null);
  const pcmSourceSampleRateRef = useRef(0);
  const pendingPCMFramesRef = useRef<ArrayBuffer[]>([]);
  const [status, setStatusState] = useState<VoiceMessageRecorderStatus>("idle");
  const transcriptionError = useRef("");
  const { stream: audioStream } = useAudioStream({
    channels: 1,
    encoding: "float32",
    onBuffer: handleAudioBuffer,
    sampleRate: 48_000,
  });

  useEffect(() => {
    onTranscriptRef.current = onTranscript;
    onErrorRef.current = onError;
  }, [onTranscript, onError]);

  const setStatus = useCallback((nextStatus: VoiceMessageRecorderStatus) => {
    statusRef.current = nextStatus;
    if (mountedRef.current) setStatusState(nextStatus);
  }, []);

  const clearMaxDurationTimer = useCallback(() => {
    if (maxDurationTimerRef.current !== null) {
      clearTimeout(maxDurationTimerRef.current);
      maxDurationTimerRef.current = null;
    }
  }, []);

  const stopNativeRecorder = useCallback(() => {
    if (recorderStopRef.current) return recorderStopRef.current;
    const stopping = (async () => {
      await recorder.stop();
    })().finally(() => {
      if (recorderStopRef.current === stopping) recorderStopRef.current = null;
    });
    recorderStopRef.current = stopping;
    return stopping;
  }, [recorder]);

  const releaseRecordingMode = useCallback(async () => {
    const lease = audioLeaseRef.current;
    try {
      await lease?.run(async () => {
        await setAudioModeAsync({
          allowsRecording: false,
          interruptionMode: "doNotMix",
          playsInSilentMode: true,
          shouldPlayInBackground: false,
          shouldRouteThroughEarpiece: false,
        });
      });
    } catch {
      // The recorder has already released the microphone. Audio mode reset is
      // best-effort so a platform interruption does not discard valid audio.
    } finally {
      lease?.release();
      if (audioLeaseRef.current === lease) audioLeaseRef.current = null;
    }
  }, []);

  const stopAudioStream = useCallback(() => {
    try {
      audioStream.stop();
    } catch {
      // Starting the optional PCM stream can fail on devices that do not allow
      // concurrent microphone clients. Voice file recording remains usable.
    }
  }, [audioStream]);

  const clearASRTimers = useCallback(() => {
    if (asrCompletionTimerRef.current !== null) {
      clearTimeout(asrCompletionTimerRef.current);
      asrCompletionTimerRef.current = null;
    }
  }, []);

  const closeASR = useCallback(() => {
    clearASRTimers();
    stopAudioStream();
    asrClientRef.current?.close();
    asrClientRef.current = null;
    asrPendingRef.current = false;
    asrReadyRef.current = false;
    asrCommitRequestedRef.current = false;
    pcmEncoderRef.current = null;
    pcmSourceSampleRateRef.current = 0;
    pendingPCMFramesRef.current = [];
  }, [clearASRTimers, stopAudioStream]);

  const discardPreparedRecording = useCallback(() => {
    pendingRecordingRef.current?.cleanup();
    pendingRecordingRef.current = null;
    finishRef.current?.(null);
    finishRef.current = null;
  }, []);

  const publishPendingRecording = useCallback(() => {
    const pending = pendingRecordingRef.current;
    if (!pending || asrPendingRef.current) return;
    setStatus("recorded");
    // 自动停录时手指可能仍在屏幕上。只向已松手的那一次请求交付文件。
    const finish = finishRef.current;
    if (!finish) return;
    finishRef.current = null;
    pendingRecordingRef.current = null;
    // 实时识别只供预览，超时或失败不能把未完成的文字附在语音上。
    if (finalTranscriptRef.current)
      pending.transcript = finalTranscriptRef.current;
    finish(pending);
  }, [setStatus]);

  const fail = useCallback(
    async (caughtError: unknown) => {
      clearMaxDurationTimer();
      closeASR();
      const version = operationVersionRef.current;
      await releaseRecordingMode();
      if (version !== operationVersionRef.current) return;
      discardPreparedRecording();
      const message = getRecordingErrorMessage(caughtError);
      if (mountedRef.current) onErrorRef.current?.(message);
      setStatus("idle");
    },
    [
      clearMaxDurationTimer,
      closeASR,
      discardPreparedRecording,
      releaseRecordingMode,
      setStatus,
    ],
  );

  function failASR(asrClient: SpeechStream, message: string) {
    if (asrClientRef.current !== asrClient) return;

    asrClientRef.current = null;
    asrPendingRef.current = false;
    asrReadyRef.current = false;
    asrCommitRequestedRef.current = false;
    pcmEncoderRef.current = null;
    pcmSourceSampleRateRef.current = 0;
    pendingPCMFramesRef.current = [];
    clearASRTimers();
    stopAudioStream();
    asrClient.close();
    transcriptionError.current = message;
    publishPendingRecording();
  }

  function sendPCMFrames(frames: ArrayBuffer[]) {
    if (frames.length === 0 || !asrPendingRef.current) return;
    const asrClient = asrClientRef.current;
    if (!asrClient || !asrReadyRef.current) {
      pendingPCMFramesRef.current.push(...frames);
      return;
    }
    try {
      frames.forEach((frame) => asrClient.sendAudio(frame));
    } catch (caughtError) {
      failASR(asrClient, getASRErrorMessage(caughtError));
    }
  }

  function commitASRIfReady() {
    const asrClient = asrClientRef.current;
    if (!asrCommitRequestedRef.current || !asrReadyRef.current || !asrClient) {
      return;
    }
    asrCommitRequestedRef.current = false;
    try {
      asrClient.commit();
    } catch (caughtError) {
      failASR(asrClient, getASRErrorMessage(caughtError));
    }
  }

  function handleAudioBuffer(buffer: AudioStreamBuffer) {
    if (!asrPendingRef.current) return;
    const asrClient = asrClientRef.current;
    if (!asrClient) return;

    try {
      if (!pcmEncoderRef.current) {
        pcmEncoderRef.current = new PCM16StreamEncoder(buffer.sampleRate);
        pcmSourceSampleRateRef.current = buffer.sampleRate;
      } else if (pcmSourceSampleRateRef.current !== buffer.sampleRate) {
        throw new Error("录音设备切换了采样率");
      }
      const samples = decodeFloat32Mono(buffer.data, buffer.channels);
      sendPCMFrames(pcmEncoderRef.current.push(samples));
    } catch (caughtError) {
      failASR(asrClient, getASRErrorMessage(caughtError));
    }
  }

  function startASR() {
    if (!speech?.available || AppState.currentState !== "active") return;
    const asrClient = speech.create({
      onCompleted: (text) => {
        if (asrClientRef.current !== asrClient) return;
        asrClientRef.current = null;
        asrPendingRef.current = false;
        asrReadyRef.current = false;
        asrCommitRequestedRef.current = false;
        clearASRTimers();
        if (
          !voiceDeadlineRef.current ||
          currentTimestampMS() <= voiceDeadlineRef.current
        ) {
          finalTranscriptRef.current = text.trim();
        }
        if (mountedRef.current) onTranscriptRef.current?.(text);
        publishPendingRecording();
      },
      onError: () => failASR(asrClient, "语音转写未完成"),
      onTranscript: (text) => {
        if (asrClientRef.current === asrClient && mountedRef.current) {
          onTranscriptRef.current?.(text);
        }
      },
    });

    asrClientRef.current = asrClient;
    asrPendingRef.current = true;
    asrReadyRef.current = false;
    asrCommitRequestedRef.current = false;
    pcmEncoderRef.current = null;
    pcmSourceSampleRateRef.current = 0;
    pendingPCMFramesRef.current = [];
    clearASRTimers();

    void asrClient
      .connect()
      .then(() => {
        if (asrClientRef.current !== asrClient) return;
        asrReadyRef.current = true;
        const pendingFrames = pendingPCMFramesRef.current;
        pendingPCMFramesRef.current = [];
        sendPCMFrames(pendingFrames);
        commitASRIfReady();
      })
      .catch((caughtError: unknown) => {
        failASR(asrClient, getASRErrorMessage(caughtError));
      });
  }

  async function stopRecording(action?: "voice" | "text") {
    if (statusRef.current === "requesting") {
      stopRequestedRef.current = true;
      return;
    }
    // 从松手开始计时，和录音文件收尾并行。到时长上限先停录，仍须等用户松手决定去向。
    const client = asrClientRef.current;
    if (client && asrPendingRef.current && action === "voice") {
      voiceDeadlineRef.current =
        currentTimestampMS() + VOICE_TRANSCRIPT_GRACE_MS;
      if (asrCompletionTimerRef.current !== null)
        clearTimeout(asrCompletionTimerRef.current);
      asrCompletionTimerRef.current = setTimeout(() => {
        if (client !== asrClientRef.current) return;
        closeASR();
        publishPendingRecording();
      }, VOICE_TRANSCRIPT_GRACE_MS);
    }
    if (statusRef.current !== "recording") return;

    const operationVersion = operationVersionRef.current;
    const heldDuration = currentTimestampMS() - startedAtRef.current;
    setStatus("processing");
    clearMaxDurationTimer();

    stopAudioStream();
    const encoder = pcmEncoderRef.current;
    pcmEncoderRef.current = null;
    pcmSourceSampleRateRef.current = 0;
    if (encoder) sendPCMFrames(encoder.flush());
    if (asrPendingRef.current) {
      asrCommitRequestedRef.current = true;
      commitASRIfReady();
    }

    try {
      await stopNativeRecorder();
      const recorderStatus = recorder.getStatus();
      const uri = recorder.uri ?? recorderStatus.url;
      const measuredDuration = Math.max(
        recorderStatus.durationMillis,
        heldDuration,
      );
      const durationMS = Math.min(
        VOICE_MESSAGE_MAX_DURATION_MS,
        Math.round(measuredDuration),
      );

      await releaseRecordingMode();

      if (operationVersionRef.current !== operationVersion) {
        if (uri) safeDeleteFile(new File(uri));
        return;
      }
      if (!uri) throw new Error("没有生成有效的语音文件");

      const file = new File(uri);
      if (!file.exists || file.size <= 0) {
        safeDeleteFile(file);
        throw new Error("没有录制到有效的语音内容");
      }
      if (
        heldDuration < VOICE_MESSAGE_MIN_DURATION_MS ||
        durationMS < VOICE_MESSAGE_MIN_DURATION_MS
      ) {
        safeDeleteFile(file);
        throw new Error("录音时间太短，请重新录制");
      }
      if (file.size > VOICE_MESSAGE_MAX_BYTES) {
        safeDeleteFile(file);
        throw new Error("语音文件超过 1 MiB，请重新录制");
      }

      const prepared: PreparedClientVoiceMessage = {
        cleanup: createFileCleanup(uri),
        durationMS,
        upload: {
          mimeType: VOICE_RECORDING_FORMAT.mimeType,
          name: `voice-message${VOICE_RECORDING_FORMAT.extension}`,
          sizeBytes: file.size,
          uri,
        },
      };

      pendingRecordingRef.current = prepared;
      if (asrPendingRef.current) setStatus("transcribing");
      publishPendingRecording();
    } catch (caughtError: unknown) {
      if (operationVersionRef.current === operationVersion)
        await fail(caughtError);
    }
  }

  useEffect(() => {
    stopRecordingRef.current = stopRecording;
  });

  function finishRecording(action: "voice" | "text") {
    if (
      finishRef.current ||
      statusRef.current === "idle" ||
      statusRef.current === "requesting"
    )
      return null;
    return new Promise<PreparedClientVoiceMessage | null>((resolve) => {
      finishRef.current = resolve;
      if (statusRef.current === "recorded") publishPendingRecording();
      else void stopRecording(action);
    });
  }

  const discardPreparedNativeRecording = useCallback(async () => {
    const uri = recorder.uri || recorder.getStatus().url;
    try {
      await stopNativeRecorder();
    } catch {
      // Stopping a prepared recorder that never started can reject on some
      // devices, but still releases the native recording session.
    }
    const path = uri || recorder.uri;
    if (path) safeDeleteFile(new File(path));
  }, [recorder]);

  function beginRecorderPreparation() {
    const activePreparation = recorderPreparationRef.current;
    if (activePreparation) return activePreparation;

    const operationVersion = operationVersionRef.current + 1;
    operationVersionRef.current = operationVersion;
    stopRequestedRef.current = false;
    clearMaxDurationTimer();
    closeASR();
    discardPreparedRecording();
    transcriptionError.current = "";

    const preparation = (async () => {
      try {
        assertVoiceRecordingPlatformSupport();
        const lease = await audioFocus.acquire("recording", async () => {
          // Normal stop/reset can already be in flight while status has moved
          // beyond recording. A call must still wait for the native microphone.
          try {
            await recorderStopRef.current;
          } catch (error) {
            if (mountedRef.current && recorder.getStatus().isRecording)
              throw error;
          }
          if (
            !mountedRef.current ||
            operationVersionRef.current !== operationVersion
          )
            return;
          const interrupted =
            statusRef.current === "recording" ||
            statusRef.current === "requesting" ||
            recorder.getStatus().isRecording;
          if (!interrupted) return;
          operationVersionRef.current++;
          stopRequestedRef.current = true;
          clearMaxDurationTimer();
          closeASR();
          try {
            await stopNativeRecorder();
          } catch (error) {
            if (mountedRef.current && recorder.getStatus().isRecording)
              throw error;
          }
          const uri = recorder.uri || recorder.getStatus().url;
          if (uri) safeDeleteFile(new File(uri));
          setStatus("idle");
          if (mountedRef.current)
            onErrorRef.current?.("录音已停止，请完成通话后重新录制");
        });
        audioLeaseRef.current = lease;
        stopActiveVoicePlayback();

        // Android 重复申请已授予的权限也可能让页面短暂失焦，打断正在按住的录音手势。
        let permission = await getRecordingPermissionsAsync();
        if (
          stopRequestedRef.current ||
          operationVersionRef.current !== operationVersion
        )
          return false;
        if (!permission.granted && permission.canAskAgain) {
          permission = await requestRecordingPermissionsAsync();
        }
        if (!permission.granted) {
          throw new Error("需要麦克风权限才能发送语音消息");
        }
        if (
          stopRequestedRef.current ||
          operationVersionRef.current !== operationVersion
        ) {
          await releaseRecordingMode();
          return false;
        }

        await lease.run(async () => {
          await setAudioModeAsync({
            allowsRecording: true,
            interruptionMode: "doNotMix",
            playsInSilentMode: true,
            shouldPlayInBackground: false,
            shouldRouteThroughEarpiece: false,
          });
        });
        if (
          stopRequestedRef.current ||
          operationVersionRef.current !== operationVersion
        ) {
          await releaseRecordingMode();
          return false;
        }

        const currentRecorderStatus = recorder.getStatus();
        if (!currentRecorderStatus.canRecord) {
          await lease.run(() => recorder.prepareToRecordAsync());
        }
        if (
          stopRequestedRef.current ||
          operationVersionRef.current !== operationVersion
        ) {
          await discardPreparedNativeRecording();
          await releaseRecordingMode();
          return false;
        }

        return true;
      } catch (caughtError: unknown) {
        if (
          !stopRequestedRef.current &&
          operationVersionRef.current === operationVersion
        ) {
          await fail(caughtError);
        } else {
          await releaseRecordingMode();
        }
        return false;
      }
    })();

    recorderPreparationRef.current = preparation;
    void preparation.then(() => {
      if (recorderPreparationRef.current === preparation) {
        recorderPreparationRef.current = null;
      }
    });
    return preparation;
  }

  async function ensureRecorderPrepared() {
    if (cancellingRef.current) await cancellingRef.current;
    if (!mountedRef.current) return false;
    const currentRecorderStatus = recorder.getStatus();
    if (
      audioLeaseRef.current?.current() &&
      currentRecorderStatus.canRecord &&
      !currentRecorderStatus.isRecording
    ) {
      return true;
    }

    return await beginRecorderPreparation();
  }

  async function prepareRecording() {
    // Composer prewarm must not reserve the microphone while merely viewing a
    // conversation. Native preparation runs on the explicit recording gesture.
    assertVoiceRecordingPlatformSupport();
  }

  async function startRecording() {
    if (
      statusRef.current === "requesting" ||
      statusRef.current === "recording" ||
      statusRef.current === "processing" ||
      statusRef.current === "transcribing"
    ) {
      return;
    }

    voiceDeadlineRef.current = 0;
    finalTranscriptRef.current = "";
    transcriptionError.current = "";
    setStatus("requesting");

    try {
      if (!(await ensureRecorderPrepared())) {
        setStatus("idle");
        return;
      }
      if (stopRequestedRef.current) {
        await discardPreparedNativeRecording();
        await releaseRecordingMode();
        setStatus("idle");
        return;
      }

      const operationVersion = operationVersionRef.current;
      startedAtRef.current = currentTimestampMS();
      if (!audioLeaseRef.current?.current())
        throw new Error("音频已由通话接管");
      recorder.record();
      setStatus("recording");
      maxDurationTimerRef.current = setTimeout(() => {
        void stopRecordingRef.current();
      }, VOICE_MESSAGE_MAX_DURATION_MS);

      try {
        if (transcriptionEnabled) startASR();
      } catch (caughtError: unknown) {
        if (mountedRef.current) {
          transcriptionError.current = getASRErrorMessage(caughtError);
        }
      }

      if (asrPendingRef.current) {
        try {
          await audioLeaseRef.current?.run(() => audioStream.start());
          if (
            operationVersionRef.current !== operationVersion ||
            !isRecordingActive()
          ) {
            stopAudioStream();
          }
        } catch (caughtError: unknown) {
          const asrClient = asrClientRef.current;
          if (asrClient) failASR(asrClient, getASRErrorMessage(caughtError));
        }
      }
    } catch (caughtError: unknown) {
      await fail(caughtError);
    }
  }

  const resetRecording = useCallback(() => {
    operationVersionRef.current += 1;
    stopRequestedRef.current = true;
    clearMaxDurationTimer();
    closeASR();
    const phase = statusRef.current;
    if (
      !cancellingRef.current &&
      (phase === "recording" ||
        (phase === "idle" && recorder.getStatus().canRecord))
    ) {
      // 松手取消后可能马上再次按下，先等原录音停止并释放麦克风。
      cancellingRef.current = discardPreparedNativeRecording()
        .finally(releaseRecordingMode)
        .finally(() => {
          cancellingRef.current = null;
        });
    } else if (phase === "requesting") {
      void releaseRecordingMode();
    }
    discardPreparedRecording();
    transcriptionError.current = "";
    setStatus("idle");
  }, [
    clearMaxDurationTimer,
    closeASR,
    discardPreparedNativeRecording,
    discardPreparedRecording,
    recorder,
    releaseRecordingMode,
    setStatus,
  ]);

  function isRecordingActive() {
    return statusRef.current === "recording";
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      operationVersionRef.current += 1;
      stopRequestedRef.current = true;
      clearMaxDurationTimer();
      closeASR();
      discardPreparedRecording();
      // useAudioRecorder owns the native shared object's release. Calling
      // recorder methods here races with that cleanup during Fast Refresh and
      // can access an object Expo has already released.
      void releaseRecordingMode();
    };
  }, [
    clearMaxDurationTimer,
    closeASR,
    discardPreparedRecording,
    releaseRecordingMode,
  ]);

  return {
    finishRecording,
    prepareRecording,
    resetRecording,
    startRecording,
    status,
    transcriptionError: () => transcriptionError.current,
  };
}

function assertVoiceRecordingPlatformSupport() {
  if (Platform.OS === "android" && Number(Platform.Version) < 29) {
    throw new Error("当前 Android 版本暂不支持发送语音消息");
  }
}

function createFileCleanup(uri: string) {
  let cleaned = false;
  return () => {
    if (cleaned) return;
    cleaned = true;
    safeDeleteFile(new File(uri));
  };
}

function safeDeleteFile(file: File) {
  try {
    if (file.exists) file.delete();
  } catch {
    // Cache cleanup is best-effort; the operating system can reclaim this file.
  }
}

function getRecordingErrorMessage(error: unknown) {
  if (error instanceof Error && error.message.trim()) return error.message;
  return "录音失败，请重新尝试";
}

function getASRErrorMessage(error: unknown) {
  if (error instanceof Error && error.message.trim()) return error.message;
  return "语音识别失败";
}

function currentTimestampMS() {
  return Date.now();
}
