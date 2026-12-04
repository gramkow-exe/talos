// Expo app config. Values from apps/mobile/.env.local (loaded by the Expo CLI):
//   APPLE_TEAM_ID  → signing team written into the generated Xcode project
//   IOS_BUNDLE_ID  → iOS bundle id and Android package (default com.talos.app)
//   IOS_PUSH=1     → keep the Push Notifications entitlement (needs an App ID with Push; Xcode creates it
//                    when an account of the team is signed in). Off by default: reminders are local
//                    notifications and work without push, and the build signs with the team's wildcard profile.
import type { ExpoConfig } from 'expo/config';
import { withEntitlementsPlist, type ConfigPlugin } from 'expo/config-plugins';

const withoutPush: ConfigPlugin = (c) => withEntitlementsPlist(c, (m) => { delete m.modResults['aps-environment']; return m; });
const push = process.env.IOS_PUSH === '1';

const bundleId = process.env.IOS_BUNDLE_ID || 'com.talos.app';
const teamId = process.env.APPLE_TEAM_ID || undefined;

const config: ExpoConfig = {
  name: 'Talos',
  slug: 'talos',
  scheme: 'talos',
  version: '0.1.0',
  orientation: 'portrait',
  icon: './assets/icon.png',
  userInterfaceStyle: 'automatic',
  backgroundColor: '#161616',
  ios: {
    bundleIdentifier: bundleId,
    appleTeamId: teamId,
    supportsTablet: true,
    infoPlist: {
      // Personal app talking to the user's own Mac over plain HTTP (Tailscale 100.x / *.ts.net / LAN .local).
      NSAppTransportSecurity: { NSAllowsArbitraryLoads: true, NSAllowsLocalNetworking: true },
      NSLocalNetworkUsageDescription: 'O Talos se conecta ao seu Mac na rede local para sincronizar.',
      NSCameraUsageDescription: 'A câmera é usada para ler o QR code de pareamento com o Mac.',
      NSMicrophoneUsageDescription: 'O microfone é usado para gravar notas de áudio.',
      ITSAppUsesNonExemptEncryption: false,
    },
  },
  android: {
    package: bundleId,
    adaptiveIcon: {
      backgroundColor: '#161616',
      foregroundImage: './assets/android-icon-foreground.png',
      backgroundImage: './assets/android-icon-background.png',
      monochromeImage: './assets/android-icon-monochrome.png',
    },
    permissions: ['android.permission.RECORD_AUDIO', 'android.permission.CAMERA', 'android.permission.POST_NOTIFICATIONS', 'android.permission.SCHEDULE_EXACT_ALARM'],
  },
  plugins: [
    'expo-router',
    'expo-sqlite',
    'expo-secure-store',
    'expo-status-bar',
    ['expo-audio', { microphonePermission: 'O microfone é usado para gravar notas de áudio.', enableBackgroundRecording: true }],
    ['expo-camera', { cameraPermission: 'A câmera é usada para ler o QR code de pareamento com o Mac.', microphonePermission: false, recordAudioAndroid: false }],
    ['expo-notifications', { color: '#F2542D' }],
    'expo-background-task',
    ['expo-splash-screen', { image: './assets/splash-icon.png', imageWidth: 120, backgroundColor: '#161616' }],
    ['expo-build-properties', { android: { usesCleartextTraffic: true } }],
    'expo-image',
  ],
  experiments: { typedRoutes: false },
};

export default push ? config : (withoutPush(config) as ExpoConfig);
