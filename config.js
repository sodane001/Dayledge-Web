// Dayledge Web の設定。
// 1.1.0 から、Google のログインはサイトの Worker（/api/dayledge-web/）が行う。
// OAuth クライアント ID とシークレットは Worker 側の設定（wrangler.jsonc の vars とシークレット）にあり、ここには入れない。
window.DAYLEDGE_CONFIG = {
  authBase: '/api/dayledge-web'
};
