// Dynamic Expo config. Expo passes the static app.json in as `config`; we spread
// it through UNCHANGED and only inject the friend-update backend secret at
// resolve time. The real value comes from the EAS environment variable
// `MINT_API_SECRET` (production environment), which EAS places on process.env
// during `eas update --environment production`. When the env var is absent
// (local dev, plain `expo config`), we fall back to app.json's value and then to
// an empty string, so the mint/poll/purge round-trip stays safely dormant.
module.exports = ({ config }) => ({
  ...config,
  extra: {
    ...config.extra,
    mintApiSecret: process.env.MINT_API_SECRET ?? config.extra?.mintApiSecret ?? '',
  },
});
