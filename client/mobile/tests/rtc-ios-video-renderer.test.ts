import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("iOS camera rendering stays attached to WebRTC across flips, hiding and track replacement", { skip: process.platform !== "darwin" }, () => {
  const source = readFileSync(new URL("../node_modules/@livekit/react-native-webrtc/ios/RCTWebRTC/LKRNRTCVideoViewManager.m", import.meta.url), "utf8");
  const setter = source.match(/- \(void\)setVideoTrack:[\s\S]*?\n\}/)?.[0];
  const moved = source.match(/- \(void\)didMoveToWindow[\s\S]*?\n\}/)?.[0];
  assert.ok(setter && moved);
  const directory = mkdtempSync(join(tmpdir(), "magicchat-video-renderer-"));
  try {
    const file = join(directory, "renderer.m"), binary = join(directory, "renderer-test");
    writeFileSync(file, `
#import <Foundation/Foundation.h>
#import <CoreVideo/CoreVideo.h>
#import <dispatch/dispatch.h>
enum { LKRTCVideoRotation_0 = 0 };
@interface LKRTCCVPixelBuffer : NSObject
- (instancetype)initWithPixelBuffer:(CVPixelBufferRef)buffer;
@end
@implementation LKRTCCVPixelBuffer
- (instancetype)initWithPixelBuffer:(CVPixelBufferRef)buffer { return [super init]; }
@end
@interface LKRTCVideoFrame : NSObject
- (instancetype)initWithBuffer:(id)buffer rotation:(int)rotation timeStampNs:(int64_t)time;
- (instancetype)newI420VideoFrame;
@end
@implementation LKRTCVideoFrame
- (instancetype)initWithBuffer:(id)buffer rotation:(int)rotation timeStampNs:(int64_t)time { return [super init]; }
- (instancetype)newI420VideoFrame { return self; }
@end
@interface Renderer : NSObject
@property int frames;
- (void)renderFrame:(id)frame;
@end
@implementation Renderer
- (void)renderFrame:(id)frame { self.frames++; }
@end
@interface LKRNVideoCaptureController : NSObject @end
@implementation LKRNVideoCaptureController @end
@interface LKRTCVideoTrack : NSObject
@property id captureController;
@property NSMutableSet<Renderer *> *renderers;
- (void)addRenderer:(Renderer *)renderer;
- (void)removeRenderer:(Renderer *)renderer;
- (void)frame;
@end
@implementation LKRTCVideoTrack
- (instancetype)init { if (self = [super init]) { _renderers = [NSMutableSet set]; _captureController = [LKRNVideoCaptureController new]; } return self; }
- (void)addRenderer:(Renderer *)renderer { [self.renderers addObject:renderer]; }
- (void)removeRenderer:(Renderer *)renderer { [self.renderers removeObject:renderer]; }
- (void)frame { for (Renderer *renderer in self.renderers) [renderer renderFrame:nil]; }
@end
@interface Module : NSObject
@property dispatch_queue_t workerQueue;
@end
@implementation Module @end
@interface PIP : NSObject
@property LKRTCVideoTrack *videoTrack;
@end
@implementation PIP @end
@interface LKRNRTCVideoView : NSObject
@property(nonatomic) LKRTCVideoTrack *videoTrack;
@property Renderer *videoView;
@property NSObject *window;
@property Module *module;
@property PIP *pipController;
@property NSObject *cameraPreview;
- (void)updateCameraPreview;
- (void)didMoveToWindow;
@end
@implementation LKRNRTCVideoView
- (void)updateCameraPreview { self.cameraPreview = [NSObject new]; }
${setter}
${moved}
@end
#define CHECK(condition) do { if (!(condition)) { fprintf(stderr, "failed at %d\\n", __LINE__); exit(1); } } while (0)
static void flush(Module *module, dispatch_block_t done) {
    dispatch_async(module.workerQueue, ^{ dispatch_async(dispatch_get_main_queue(), done); });
}
int main(void) {
    @autoreleasepool {
        LKRNRTCVideoView *view = [LKRNRTCVideoView new];
        view.module = [Module new]; view.module.workerQueue = dispatch_queue_create("video-renderer-test", DISPATCH_QUEUE_SERIAL);
        view.videoView = [Renderer new]; view.pipController = [PIP new]; view.window = [NSObject new];
        LKRTCVideoTrack *camera = [LKRTCVideoTrack new], *replacement = [LKRTCVideoTrack new];
        dispatch_async(dispatch_get_main_queue(), ^{
            view.videoTrack = camera;
            flush(view.module, ^{
                CHECK(camera.renderers.count == 1);
                int frames = view.videoView.frames;
                [camera frame]; [camera frame];
                CHECK(view.videoView.frames == frames + 2);
                view.window = nil; [view didMoveToWindow];
                flush(view.module, ^{
                    CHECK(camera.renderers.count == 0);
                    view.window = [NSObject new]; [view didMoveToWindow];
                    flush(view.module, ^{
                        CHECK(camera.renderers.count == 1);
                        view.videoTrack = replacement;
                        flush(view.module, ^{
                            CHECK(camera.renderers.count == 0 && replacement.renderers.count == 1);
                            CHECK(view.pipController.videoTrack == replacement);
                            view.videoTrack = nil;
                            flush(view.module, ^{ CHECK(replacement.renderers.count == 0); puts("RTC_VIDEO_RENDERER_PASS"); exit(0); });
                        });
                    });
                });
            });
        });
        dispatch_main();
    }
}
`);
    execFileSync("xcrun", ["clang", "-fobjc-arc", "-fblocks", "-framework", "Foundation", "-framework", "CoreVideo", file, "-o", binary], { timeout: 30000, stdio: "pipe" });
    assert.match(execFileSync(binary, { timeout: 10000, encoding: "utf8" }), /RTC_VIDEO_RENDERER_PASS/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
