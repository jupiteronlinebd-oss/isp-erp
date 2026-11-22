import type { ExpoConfig, ConfigContext } from 'expo/config';

export default ({ config }: ConfigContext): ExpoConfig => {
  const source = process.env.EAS_BUILD_GIT_COMMIT_HASH || process.env.EXPO_PUBLIC_SOURCE_SHA || '';
  return { ...config, name:config.name || 'JupiterBD ERP Mobile', slug:config.slug || 'jupiterbd-erp-mobile', extra:{ ...config.extra, mobileUiRevision:'reference-2026-11-22', sourceSha:/^[a-f0-9]{40}$/i.test(source) ? source : null } };
};
