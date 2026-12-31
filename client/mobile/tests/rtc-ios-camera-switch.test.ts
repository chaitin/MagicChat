import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("iOS native constraints switch the device on the same capturer and recover after failure", { skip: process.platform !== "darwin" }, () => {
  const controller = readFileSync(new URL("../node_modules/@livekit/react-native-webrtc/ios/RCTWebRTC/LKRNVideoCaptureController.m", import.meta.url), "utf8");
  const method = controller.match(/- \(void\)applyConstraints:[\s\S]*?\n\}/)?.[0];
  assert.ok(method);
  const directory = mkdtempSync(join(tmpdir(), "magicchat-camera-switch-"));
  try {
    const source = join(directory, "camera.m"), binary = join(directory, "camera-test");
    writeFileSync(source, `
#import <Foundation/Foundation.h>
@interface LKRNVideoCaptureController : NSObject
@property NSString *deviceId;
@property BOOL usingFrontCamera, running, failNextStart;
@property int width, height, frameRate, starts, stops;
@property NSObject *capturer;
- (void)determineDevice:(NSDictionary *)constraints;
- (void)startCapture;
- (void)stopCapture;
- (void)applyConstraints:(NSDictionary *)constraints error:(NSError **)error;
@end
@implementation LKRNVideoCaptureController
- (void)determineDevice:(NSDictionary *)constraints {
    self.deviceId = constraints[@"deviceId"];
    self.usingFrontCamera = [constraints[@"facingMode"] isEqualToString:@"user"];
}
- (void)startCapture { self.starts++; self.running = !self.failNextStart; self.failNextStart = NO; }
- (void)stopCapture { self.stops++; self.running = NO; }
${method}
@end
#define CHECK(condition) do { if (!(condition)) { fprintf(stderr, "failed at %d\\n", __LINE__); exit(1); } } while (0)
static NSDictionary *options(NSString *device, NSString *facing) {
    return @{@"deviceId": device, @"facingMode": facing, @"width": @640, @"height": @360, @"frameRate": @15};
}
int main(void) {
    @autoreleasepool {
        LKRNVideoCaptureController *camera = [LKRNVideoCaptureController new];
        camera.capturer = [NSObject new];
        NSObject *capturer = camera.capturer;
        [camera applyConstraints:options(@"front", @"user") error:nil];
        CHECK(camera.starts == 0 && camera.stops == 0);
        [camera startCapture];
        for (int i = 0; i < 6; i++) {
            BOOL back = i % 2 == 0;
            [camera applyConstraints:options(back ? @"back" : @"front", back ? @"environment" : @"user") error:nil];
            CHECK(camera.running && camera.usingFrontCamera != back);
            CHECK(camera.capturer == capturer);
        }
        CHECK(camera.stops == 6 && camera.starts == 7);
        [camera applyConstraints:options(@"front", @"user") error:nil];
        CHECK(camera.stops == 6 && camera.starts == 7);
        // Dimension-only updates retain the current device.
        [camera applyConstraints:@{@"width": @1280, @"height": @720, @"frameRate": @15} error:nil];
        CHECK([camera.deviceId isEqualToString:@"front"] && camera.width == 1280);
        NSError *error = nil;
        camera.failNextStart = YES;
        [camera applyConstraints:options(@"back", @"environment") error:&error];
        CHECK(error && camera.running && camera.usingFrontCamera);
        CHECK([camera.deviceId isEqualToString:@"front"] && camera.width == 1280);
        CHECK(camera.capturer == capturer);
        [camera stopCapture];
        int starts = camera.starts;
        [camera applyConstraints:options(@"back", @"environment") error:nil];
        CHECK(!camera.running && !camera.usingFrontCamera && camera.starts == starts);
        puts("RTC_NATIVE_CAMERA_SWITCH_PASS");
    }
}
`);
    execFileSync("xcrun", ["clang", "-fobjc-arc", "-framework", "Foundation", source, "-o", binary], { timeout: 30000, stdio: "pipe" });
    assert.match(execFileSync(binary, { timeout: 10000, encoding: "utf8" }), /RTC_NATIVE_CAMERA_SWITCH_PASS/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
