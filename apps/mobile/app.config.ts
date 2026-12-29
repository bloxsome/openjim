import type { ConfigContext, ExpoConfig } from 'expo/config';

/**
 * A gym's branded app is this same code with different values here.
 * Set these in the build environment (or an .env file) per gym:
 *
 *   OPENJIM_APP_NAME      name under the icon            (default "OpenJim")
 *   OPENJIM_APP_SLUG      Expo project slug              (default "openjim")
 *   OPENJIM_APP_ID        bundle id / Android package    (default "org.openjim.app")
 *   OPENJIM_APP_SCHEME    scheme of links to the app     (default "openjim", see .env.example)
 *   OPENJIM_APP_VERSION   version shown in the stores    (default "0.1.0")
 *   OPENJIM_BRAND_COLOR   primary color, hex             (default: what each gym sets in Settings)
 *   EXPO_PUBLIC_API_URL   the gym's OpenJim server       (default http://localhost:4000)
 */
export default ({ config }: ConfigContext): ExpoConfig => {
  const appId = process.env.OPENJIM_APP_ID ?? 'org.openjim.app';
  return {
    ...config,
    name: process.env.OPENJIM_APP_NAME ?? 'OpenJim',
    slug: process.env.OPENJIM_APP_SLUG ?? 'openjim',
    scheme: process.env.OPENJIM_APP_SCHEME ?? 'openjim',
    version: process.env.OPENJIM_APP_VERSION ?? '0.1.0',
    orientation: 'default',
    icon: './assets/icon.png',
    // On Android this also needs expo-system-ui.
    userInterfaceStyle: 'automatic',
    ios: { supportsTablet: true, bundleIdentifier: appId },
    android: {
      package: appId,
      adaptiveIcon: {
        backgroundColor: '#E6F4FE',
        foregroundImage: './assets/android-icon-foreground.png',
        backgroundImage: './assets/android-icon-background.png',
        monochromeImage: './assets/android-icon-monochrome.png',
      },
    },
    web: { favicon: './assets/favicon.png', bundler: 'metro', output: 'single' },
    plugins: [
      'expo-router',
      'expo-secure-store',
      // Until the app is there: the screens' background (`background` of @openjim/ui) in the device's scheme.
      [
        'expo-splash-screen',
        // Without an image the plugin leaves the launch screen of iOS white.
        { image: './assets/android-icon-foreground.png', imageWidth: 160, backgroundColor: '#f7f7f8', dark: { backgroundColor: '#0e0e10' } },
      ],
      [
        'expo-camera',
        // Only pictures are looked at, for the codes in them; without these two the plugin would also ask for the microphone.
        { cameraPermission: 'Staff scan the check-in codes and cards of members with the camera.', microphonePermission: false, recordAudioAndroid: false },
      ],
    ],
    extra: { brandColor: process.env.OPENJIM_BRAND_COLOR ?? null },
  };
};
