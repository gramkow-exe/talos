// Idempotent fixes to dependencies, applied on install and before native builds.
// expo-modules-jsi 58.0.24 doesn't compile with Swift 6.2 (Xcode 26.x): "sending 'slot' risks causing
// data races". Box the pointer like the package does elsewhere (UncheckedSendable). Remove this once
// Expo ships the fix or Xcode 27 is in use.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(join(process.cwd(), 'package.json'));
let pkgDir;
try { pkgDir = dirname(require.resolve('expo-modules-jsi/package.json')); } catch { process.exit(0); }
const file = join(pkgDir, 'apple/Sources/ExpoModulesJSI/Runtime/Values/JavaScriptObject.swift');
if (!existsSync(file)) process.exit(0);
const src = readFileSync(file, 'utf8');
const old = `    try runtime._withUnsafeGuaranteedRef { runtime in
      try JavaScriptActor.assumeIsolated {
        try encode(JavaScriptValue.Slot(slot), runtime)
      }
    }`;
const fix = `    // Boxed so Swift 6.2 (Xcode 26) accepts the capture in the isolated closure (Talos patch).
    let sendableSlot = UncheckedSendable(slot)
    try runtime._withUnsafeGuaranteedRef { runtime in
      try JavaScriptActor.assumeIsolated {
        try encode(JavaScriptValue.Slot(sendableSlot.value), runtime)
      }
    }`;
if (src.includes(old)) { writeFileSync(file, src.replace(old, fix)); console.log('patch-deps: expo-modules-jsi corrigido para Swift 6.2'); }
