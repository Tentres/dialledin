// Did this page load from a password-recovery link?
//
// Read at import time, and imported before './supabase' in main.jsx so it runs
// first. The Supabase client consumes the URL hash and wipes it as part of
// start-up, so by the time a component mounts there is nothing left to read.
// The PASSWORD_RECOVERY auth event is the primary signal; this is the belt to
// its braces, for the case where the event fires before Root subscribes.
const hash = typeof location === 'undefined' ? '' : location.hash

export const arrivedFromRecoveryLink = /[#&]type=recovery(&|$)/.test(hash)
