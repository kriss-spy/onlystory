import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'io.github.kriss_spy.onlystory',
  appName: 'Onlystory',
  webDir: '.cache/android-dist',
  plugins: { SystemBars: { insetsHandling: 'native' } },
};
export default config;
