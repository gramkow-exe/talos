// Talos "Tocando agora" bridge: the macOS system now-playing (any app or browser tab, YouTube Music included).
//
// Since macOS 15.4 MediaRemote only answers Apple-signed processes, so this library is loaded into
// /usr/bin/perl (platform binary) by NowPlaying.swift — the same trick as ungive/mediaremote-adapter:
//   /usr/bin/perl -e '<DynaLoader…>' talos-mr.dylib   → calls talos_mr_main()
// Protocol (one JSON object per line):
//   stdout  {"t":"state",…}            on every change
//           {"t":"art","key","mime","b64"}  when the cover changes
//   stdin   toggle | play | pause | next | prev | seek <seconds> | get
// The process exits when stdin closes (the app quit).
#import <Foundation/Foundation.h>
#include <dlfcn.h>
#include <stdio.h>

typedef void (*GetInfoFn)(dispatch_queue_t, void (^)(NSDictionary *));
typedef void (*GetClientFn)(dispatch_queue_t, void (^)(id));
typedef void (*IsPlayingFn)(dispatch_queue_t, void (^)(BOOL));
typedef NSString *(*BundleFn)(id);
typedef void (*RegisterFn)(dispatch_queue_t);
typedef Boolean (*SendFn)(int, NSDictionary *);
typedef void (*SetTimeFn)(double);

static GetInfoFn getInfo;
static GetClientFn getClient;
static IsPlayingFn isPlaying;
static BundleFn bundleOf, parentOf;
static SendFn sendCmd;
static SetTimeFn setTime;
static dispatch_queue_t q;
static NSString *lastArtKey = @"";
static NSString *lastLine = @"";
static BOOL scheduled = NO;

static void emit(NSDictionary *d) {
  NSData *j = [NSJSONSerialization dataWithJSONObject:d options:0 error:nil];
  if (!j) return;
  fwrite(j.bytes, 1, j.length, stdout);
  fputc('\n', stdout);
  fflush(stdout);
}

static id val(NSDictionary *info, NSString *k) { return info[[@"kMRMediaRemoteNowPlayingInfo" stringByAppendingString:k]]; }
static NSString *str(id v) { return [v isKindOfClass:NSString.class] ? v : @""; }
static double num(id v) { return [v respondsToSelector:@selector(doubleValue)] ? [v doubleValue] : 0; }

static void readNow(BOOL force) {
  getClient(q, ^(id client) {
    NSString *bid = client && bundleOf ? (bundleOf(client) ?: @"") : @"";
    NSString *parent = client && parentOf ? (parentOf(client) ?: @"") : @"";
    isPlaying(q, ^(BOOL playing) {
      getInfo(q, ^(NSDictionary *info) {
        NSMutableDictionary *o = [@{ @"t": @"state", @"bundle": bid, @"parent": parent, @"playing": @(playing) } mutableCopy];
        if (info.count) {
          o[@"title"] = str(val(info, @"Title"));
          o[@"artist"] = str(val(info, @"Artist"));
          o[@"album"] = str(val(info, @"Album"));
          o[@"duration"] = @(num(val(info, @"Duration")));
          o[@"elapsed"] = @(num(val(info, @"ElapsedTime")));
          o[@"rate"] = @(num(val(info, @"PlaybackRate")));
          id ts = val(info, @"Timestamp");
          o[@"timestamp"] = @([ts isKindOfClass:NSDate.class] ? [ts timeIntervalSince1970] : 0);
          NSString *id_ = str(val(info, @"ContentItemIdentifier"));
          if (!id_.length) id_ = str(val(info, @"UniqueIdentifier"));
          if (!id_.length) id_ = [NSString stringWithFormat:@"%@|%@", o[@"artist"], o[@"title"]];
          o[@"id"] = id_;
          NSData *art = val(info, @"ArtworkData");
          if ([art isKindOfClass:NSData.class] && art.length) {
            // Key by track + size: browsers send the cover a moment after the title.
            NSString *key = [NSString stringWithFormat:@"%@#%lu", id_, (unsigned long)art.length];
            o[@"artKey"] = key;
            if (![key isEqualToString:lastArtKey]) {
              lastArtKey = key;
              NSString *mime = str(val(info, @"ArtworkMIMEType"));
              emit(@{ @"t": @"art", @"key": key, @"mime": mime.length ? mime : @"image/jpeg", @"b64": [art base64EncodedStringWithOptions:0] });
            }
          } else {
            o[@"artKey"] = @"";
          }
        }
        NSData *j = [NSJSONSerialization dataWithJSONObject:o options:NSJSONWritingSortedKeys error:nil];
        NSString *line = j ? [[NSString alloc] initWithData:j encoding:NSUTF8StringEncoding] : @"";
        if (force || ![line isEqualToString:lastLine]) { lastLine = line; emit(o); }
      });
    });
  });
}

// Notifications arrive in bursts; read once after they settle.
static void schedule(void) {
  dispatch_async(q, ^{
    if (scheduled) return;
    scheduled = YES;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 120 * NSEC_PER_MSEC), q, ^{ scheduled = NO; readNow(NO); });
  });
}

static void handle(NSString *line) {
  NSArray *p = [line componentsSeparatedByString:@" "];
  NSString *c = p.firstObject ?: @"";
  // MRMediaRemoteCommand: 0 play, 1 pause, 2 toggle, 4 next, 5 previous.
  if ([c isEqualToString:@"toggle"]) sendCmd(2, nil);
  else if ([c isEqualToString:@"play"]) sendCmd(0, nil);
  else if ([c isEqualToString:@"pause"]) sendCmd(1, nil);
  else if ([c isEqualToString:@"next"]) sendCmd(4, nil);
  else if ([c isEqualToString:@"prev"]) sendCmd(5, nil);
  else if ([c isEqualToString:@"seek"] && p.count > 1 && setTime) setTime([p[1] doubleValue]);
  else if ([c isEqualToString:@"get"]) { dispatch_async(q, ^{ readNow(YES); }); return; }
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 250 * NSEC_PER_MSEC), q, ^{ readNow(NO); });
}

__attribute__((visibility("default"))) void talos_mr_main(void) {
  void *mr = dlopen("/System/Library/PrivateFrameworks/MediaRemote.framework/MediaRemote", RTLD_NOW);
  if (!mr) { emit(@{ @"t": @"error", @"msg": @"MediaRemote indisponível" }); return; }
  getInfo = dlsym(mr, "MRMediaRemoteGetNowPlayingInfo");
  getClient = dlsym(mr, "MRMediaRemoteGetNowPlayingClient");
  isPlaying = dlsym(mr, "MRMediaRemoteGetNowPlayingApplicationIsPlaying");
  bundleOf = dlsym(mr, "MRNowPlayingClientGetBundleIdentifier");
  parentOf = dlsym(mr, "MRNowPlayingClientGetParentAppBundleIdentifier");
  sendCmd = dlsym(mr, "MRMediaRemoteSendCommand");
  setTime = dlsym(mr, "MRMediaRemoteSetElapsedTime");
  RegisterFn reg = dlsym(mr, "MRMediaRemoteRegisterForNowPlayingNotifications");
  if (!getInfo || !getClient || !isPlaying || !sendCmd || !reg) { emit(@{ @"t": @"error", @"msg": @"MediaRemote mudou" }); return; }

  q = dispatch_queue_create("talos.mr", DISPATCH_QUEUE_SERIAL);
  reg(q);
  for (NSString *n in @[ @"kMRMediaRemoteNowPlayingInfoDidChangeNotification",
                         @"kMRMediaRemoteNowPlayingApplicationIsPlayingDidChangeNotification",
                         @"kMRMediaRemoteNowPlayingApplicationDidChangeNotification",
                         @"kMRMediaRemoteNowPlayingApplicationClientStateDidChange" ]) {
    [NSNotificationCenter.defaultCenter addObserverForName:n object:nil queue:nil usingBlock:^(NSNotification *_) { schedule(); }];
  }
  dispatch_async(q, ^{ readNow(YES); });

  // Commands from the app; EOF means it quit, so we go too.
  [NSThread detachNewThreadWithBlock:^{
    char buf[256];
    while (fgets(buf, sizeof buf, stdin)) {
      NSString *line = [[NSString stringWithUTF8String:buf] stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
      if (line.length) handle(line);
    }
    exit(0);
  }];
  CFRunLoopRun();
}
