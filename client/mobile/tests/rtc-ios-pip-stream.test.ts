import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("native iOS stream setter clears muted cameras and rejects late video lookups", { skip: process.platform !== "darwin" }, () => {
  const manager = readFileSync(new URL("../node_modules/@livekit/react-native-webrtc/ios/RCTWebRTC/LKRNRTCVideoViewManager.m", import.meta.url), "utf8");
  const setter = manager.match(/RCT_CUSTOM_VIEW_PROPERTY\(streamURL,[\s\S]*?\n\}/)?.[0];
  assert.ok(setter, "execute the installed native stream setter");
  const directory = mkdtempSync(join(tmpdir(), "magicchat-pip-stream-"));
  try {
    const source = join(directory, "stream.m");
    const binary = join(directory, "stream-test");
    writeFileSync(source, `
#import <Foundation/Foundation.h>
#import <dispatch/dispatch.h>

@interface LKRTCVideoTrack : NSObject @end
@implementation LKRTCVideoTrack @end
@interface LKRTCMediaStream : NSObject
@property(nonatomic, strong) NSArray *videoTracks;
@end
@implementation LKRTCMediaStream @end
@interface LKRNWebRTCModule : NSObject
@property(nonatomic, strong) dispatch_queue_t workerQueue;
@property(nonatomic, strong) NSDictionary *streams;
- (LKRTCMediaStream *)streamForReactTag:(NSString *)tag;
@end
@implementation LKRNWebRTCModule
- (LKRTCMediaStream *)streamForReactTag:(NSString *)tag { return self.streams[tag]; }
@end
@interface LKRNRTCVideoView : NSObject
@property(nonatomic, strong) LKRTCVideoTrack *videoTrack;
@property(nonatomic, strong) LKRNWebRTCModule *module;
@property(nonatomic, strong) NSObject *pipController;
@property(nonatomic) NSUInteger streamGeneration;
@end
@implementation LKRNRTCVideoView @end
@interface RCTConvert : NSObject
+ (NSString *)NSString:(id)value;
@end
@implementation RCTConvert
+ (NSString *)NSString:(id)value { return [value isKindOfClass:NSString.class] ? value : nil; }
@end
#define RCT_CUSTOM_VIEW_PROPERTY(name, type, viewClass) static void set##name(id json, viewClass *view)
#define RCTLogWarn(...) ((void)0)
${setter}

#define CHECK(condition, message) do { if (!(condition)) { fprintf(stderr, "%s\\n", message); exit(1); } } while (0)
static void flush(LKRNWebRTCModule *module, dispatch_block_t done) {
    dispatch_async(module.workerQueue, ^{ dispatch_async(dispatch_get_main_queue(), done); });
}
int main(void) {
    @autoreleasepool {
        LKRNWebRTCModule *module = [LKRNWebRTCModule new];
        module.workerQueue = dispatch_queue_create("rtc-stream-test", DISPATCH_QUEUE_SERIAL);
        LKRTCVideoTrack *camera = [LKRTCVideoTrack new];
        LKRTCMediaStream *stream = [LKRTCMediaStream new];
        stream.videoTracks = @[camera];
        module.streams = @{ @"camera": stream };
        LKRNRTCVideoView *view = [LKRNRTCVideoView new];
        view.module = module;
        NSObject *pip = [NSObject new];
        view.pipController = pip;
        dispatch_async(dispatch_get_main_queue(), ^{
            setstreamURL(@"camera", view);
            flush(module, ^{
                CHECK(view.videoTrack == camera, "initial camera must attach");
                setstreamURL(@"", view);
                CHECK(view.videoTrack == nil, "empty URL must immediately clear the native track");
                CHECK(view.pipController == pip, "clearing video must preserve the PiP controller");
                setstreamURL(@"camera", view);
                flush(module, ^{
                    CHECK(view.videoTrack == camera, "unmuting must restore the camera");
                    setstreamURL(nil, view);
                    CHECK(view.videoTrack == nil, "null URL must clear video");
                    view.videoTrack = camera;
                    setstreamURL(@"unsubscribed", view);
                    flush(module, ^{
                        CHECK(view.videoTrack == nil, "a missing stream must clear the previous camera");
                        dispatch_suspend(module.workerQueue);
                        setstreamURL(@"camera", view);
                        setstreamURL(@"", view);
                        dispatch_resume(module.workerQueue);
                        flush(module, ^{
                            CHECK(view.videoTrack == nil, "late lookup must not undo a camera mute");
                            setstreamURL(@"camera", view);
                            flush(module, ^{
                                CHECK(view.videoTrack == camera, "recovery must still work after a discarded lookup");
                                CHECK(view.pipController == pip, "fallback transitions must keep the same PiP controller");
                                puts("RTC_NATIVE_STREAM_PASS");
                                exit(0);
                            });
                        });
                    });
                });
            });
        });
        dispatch_main();
    }
}
`);
    execFileSync("xcrun", ["clang", "-fobjc-arc", "-fblocks", "-framework", "Foundation", source, "-o", binary], { timeout: 30000, stdio: "pipe" });
    const output = execFileSync(binary, { timeout: 10000, encoding: "utf8" });
    assert.match(output, /RTC_NATIVE_STREAM_PASS/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
