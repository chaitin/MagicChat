"""Audit subscribed speech separately from intentionally silent DTX intervals."""

from datetime import datetime


def audio_quality(samples, events):
    fields = ["audio_speaker_seconds", "audio_speaker_missing_seconds", "audio_speaker_missing_ratio", "audio_speakers_observed", "audio_speaker_signal_ratio", "audio_active_concealment_ratio", "audio_active_non_silent_concealment_ratio", "audio_subscription_lag_max_ms", "audio_desired_microphones_max"]
    result = dict.fromkeys(fields)
    if not samples or not any(sample.get("audioSubscriptions") for sample in samples):
        return result
    start,end = datetime.fromisoformat(samples[0]["utc"]),datetime.fromisoformat(samples[-1]["utc"])
    onset, subscribed, pending, lags = {}, set(), {}, []
    for event in events:
        utc = datetime.fromisoformat(event["utc"])
        identity = event.get("identity")
        if event["event"] == "speakers":
            speakers = set(event["speakers"])
            for old in list(pending):
                if old not in speakers:
                    del pending[old]
            for speaker in speakers:
                if speaker not in onset:
                    pending[speaker] = utc
                    if speaker in subscribed and start <= utc <= end:
                        lags.append(0)
            onset = {speaker: onset.get(speaker, utc) for speaker in speakers}
        elif event["event"] == "audio-unsubscribed":
            subscribed.discard(identity)
        elif event["event"] == "audio-subscribed":
            subscribed.add(identity)
            if identity in pending:
                lag = (utc-pending.pop(identity)).total_seconds()*1000
                if lag >= 0 and start <= utc <= end:
                    lags.append(lag)
    expected_seconds = missing_seconds = signal_seconds = 0.
    concealed = total_samples = silent_concealed = 0
    silence_supported = True
    observed, since, desired_counts = set(), {}, []
    previous = None
    for sample in samples:
        now = datetime.fromisoformat(sample["utc"])
        publications = sample.get("audioSubscriptions", [])
        desired_counts.append(sum(pub["desired"] for pub in publications if pub["source"] == "microphone"))
        active = {pub["identity"]: pub for pub in publications if pub["speaking"] and not pub["muted"] and pub["source"] == "microphone"}
        since = {identity: since.get(identity, now) for identity in active}
        reports = {row.get("trackIdentifier"): row for row in sample["reports"] if row["type"] == "inbound-rtp" and row.get("kind") == "audio" and row.get("trackIdentifier")}
        if previous is not None:
            old_time, old_reports = previous
            interval = (now-old_time).total_seconds()
            if interval > 0:
                for identity, pub in active.items():
                    # At 1Hz resolution, omit only the explicitly marked first
                    # second of each talkspurt from ongoing-speech packet audit.
                    # Switching latency is reported separately from event times.
                    if (old_time-since[identity]).total_seconds() < 1:
                        continue
                    observed.add(identity)
                    expected_seconds += interval
                    current = reports.get(pub.get("trackIdentifier"))
                    old = old_reports.get(pub.get("trackIdentifier"))
                    if not pub["desired"] or not pub["subscribed"] or current is None or old is None or current.get("packetsReceived", 0) <= old.get("packetsReceived", 0):
                        missing_seconds += interval
                        continue
                    if current.get("totalAudioEnergy", 0) > old.get("totalAudioEnergy", 0):
                        signal_seconds += interval
                    delta_total = current.get("totalSamplesReceived",0)-old.get("totalSamplesReceived",0)
                    delta_concealed = current.get("concealedSamples",0)-old.get("concealedSamples",0)
                    if delta_total >= 0 and delta_concealed >= 0:
                        total_samples += delta_total
                        concealed += delta_concealed
                        if "silentConcealedSamples" in current and "silentConcealedSamples" in old:
                            delta_silent = current["silentConcealedSamples"]-old["silentConcealedSamples"]
                            if 0 <= delta_silent <= delta_concealed:
                                silent_concealed += delta_silent
                            else:
                                silence_supported = False
                        else:
                            silence_supported = False
        previous = now, reports
    result.update(audio_speaker_seconds=expected_seconds, audio_speaker_missing_seconds=missing_seconds, audio_speaker_missing_ratio=missing_seconds/expected_seconds if expected_seconds else None, audio_speakers_observed=len(observed), audio_speaker_signal_ratio=signal_seconds/expected_seconds if expected_seconds else None, audio_active_concealment_ratio=concealed/total_samples if total_samples else None, audio_active_non_silent_concealment_ratio=(concealed-silent_concealed)/total_samples if total_samples and silence_supported else None, audio_subscription_lag_max_ms=max(lags,default=None), audio_desired_microphones_max=max(desired_counts,default=None))
    return result


def scheduled_audio_quality(samples, events, scene):
    """Cross-check the synthetic rotating-four scene against its source clock.

    Keep the existing SFU-VAD audit separately: source timing is only known for
    this test fixture, and must never be inferred for real user speech.
    """
    fields = ["audio_scheduled_speech_seconds", "audio_scheduled_missing_ratio", "audio_scheduled_concealment_ratio", "audio_scheduled_non_silent_concealment_ratio", "audio_vad_tail_seconds", "audio_source_discovery_lag_p95_ms", "audio_source_discovery_lag_max_ms", "audio_source_subscription_lag_p95_ms", "audio_source_subscription_lag_max_ms", "audio_source_subscription_unready_episodes"]
    result = dict.fromkeys(fields)
    identities = scene.get("audio_scene_identities", {})
    epoch = scene.get("audio_scene_start_unix_ms")
    ordinals = set(identities.values()) - {0}
    count = len(ordinals)
    if not samples or not epoch or not count or ordinals != set(range(1, count+1)):
        return result

    def milliseconds(utc):
        return datetime.fromisoformat(utc).timestamp()*1000

    def active(identity, slot):
        index = identities.get(identity, 0)
        return index > 0 and slot >= 0 and (index-1-(slot*4)%count+count)%count < min(4,count)

    start, end = milliseconds(samples[0]["utc"]), milliseconds(samples[-1]["utc"])
    discovery, subscriptions = {}, {}
    for event in events:
        now = milliseconds(event["utc"])
        if event["event"] in {"audio-subscribed","audio-unsubscribed"}:
            subscriptions.setdefault(event.get("identity"),[]).append((now,event["event"]=="audio-subscribed"))
        if event["event"] != "speakers" or not start <= now <= end:
            continue
        slot = int((now-epoch)//4000)
        onset = epoch+slot*4000
        if onset < start:
            continue
        for identity in event.get("speakers", []):
            if active(identity,slot):
                discovery.setdefault((slot,identity),now-onset)

    ready_lags, unready = [], 0
    for slot in range(max(0,int((start-epoch)//4000)),int((end-epoch)//4000)+1):
        onset = epoch+slot*4000
        if onset < start or onset+4000 > end:
            continue
        for identity in identities:
            if not active(identity,slot):
                continue
            timeline = sorted(subscriptions.get(identity,[]))
            before = [state for utc,state in timeline if utc<=onset]
            if before and before[-1]:
                ready_lags.append(0.)
                continue
            arrivals = [utc-onset for utc,state in timeline if state and onset<utc<onset+4000]
            if arrivals:
                ready_lags.append(min(arrivals))
            else:
                unready += 1

    speech = missing = tail = 0.
    total = concealed = non_silent = 0
    supported = True
    previous = None
    for sample in samples:
        now = milliseconds(sample["utc"])
        reports = {r.get("trackIdentifier"):r for r in sample["reports"] if r["type"]=="inbound-rtp" and r.get("kind")=="audio"}
        if previous:
            old_time, old_reports = previous
            old_slot, slot = int((old_time-epoch)//4000), int((now-epoch)//4000)
            interval = (now-old_time)/1000
            if interval > 0:
                # Integrate the scheduled silent part even when a 1 Hz sample
                # straddles the boundary. SFU speaking state is sampled at the
                # interval end, so this remains an estimate, not exact VAD lag.
                for pub in sample.get("audioSubscriptions",[]):
                    if pub.get("source")!="microphone" or not pub.get("speaking"):
                        continue
                    cursor = old_time
                    while cursor < now:
                        segment_slot = int((cursor-epoch)//4000)
                        finish = min(now,epoch+(segment_slot+1)*4000)
                        if not active(pub["identity"],segment_slot):
                            tail += (finish-cursor)/1000
                        cursor = finish
            # Only fully observed, interior speech intervals; first-second
            # admission latency is kept in the source discovery lag metrics.
            if interval > 0 and old_slot == slot:
                publications = {p["identity"]:p for p in sample.get("audioSubscriptions",[]) if p.get("source")=="microphone"}
                for identity, ordinal in identities.items():
                    if ordinal == 0:
                        continue
                    pub = publications.get(identity,{})
                    speaking = active(identity,slot)
                    if not speaking or old_time-(epoch+slot*4000)<1000:
                        continue
                    speech += interval
                    a,b = old_reports.get(pub.get("trackIdentifier")),reports.get(pub.get("trackIdentifier"))
                    if pub.get("muted") or not pub.get("desired") or not pub.get("subscribed") or not a or not b or not a.get("id") or not b.get("id") or a.get("ssrc") is None or b.get("ssrc") is None or a.get("ssrc")!=b.get("ssrc") or a["id"]!=b["id"] or b.get("packetsReceived",0)<=a.get("packetsReceived",0):
                        missing += interval
                        continue
                    received = b.get("totalSamplesReceived",0)-a.get("totalSamplesReceived",0)
                    lost = b.get("concealedSamples",0)-a.get("concealedSamples",0)
                    if received>=0 and lost>=0:
                        total += received
                        concealed += lost
                        if "silentConcealedSamples" in a and "silentConcealedSamples" in b:
                            silent = b["silentConcealedSamples"]-a["silentConcealedSamples"]
                            if 0<=silent<=lost:
                                non_silent += lost-silent
                            else:
                                supported = False
                        else:
                            supported = False
        previous = now,reports
    lags = sorted(discovery.values())
    ready_lags.sort()
    result.update(audio_scheduled_speech_seconds=speech, audio_scheduled_missing_ratio=missing/speech if speech else None, audio_scheduled_concealment_ratio=concealed/total if total else None, audio_scheduled_non_silent_concealment_ratio=non_silent/total if total and supported else None, audio_vad_tail_seconds=tail, audio_source_discovery_lag_p95_ms=lags[int((len(lags)-1)*.95)] if lags else None, audio_source_discovery_lag_max_ms=max(lags) if lags else None)
    result.update(audio_source_subscription_lag_p95_ms=ready_lags[int((len(ready_lags)-1)*.95)] if ready_lags else None,audio_source_subscription_lag_max_ms=max(ready_lags) if ready_lags else None,audio_source_subscription_unready_episodes=unready)
    return result
