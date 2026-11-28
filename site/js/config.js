// Configuration: the same Supabase project as the lab paper portal.
// The publishable (anon) key is designed to be public: data is protected by
// Row Level Security (portal schema.sql + supabase/todo_schema.sql).
window.PORTAL_CONFIG = {
  SUPABASE_URL: "https://svdushruibzmvgcilxux.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_Hr-UaHf_sGA7Iok1bzNaEA_cPdjJXwx",
  LAB_NAME: "Wang Lab",
  // Sign-in methods shown on the login page: "github", "google", "email"
  AUTH_PROVIDERS: "github,email",
};
