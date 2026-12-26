/**
 * Whether the TV's account sees technical details (server address) and skips the child's Back
 * and sign-out question. The TV chunk stays free of data-provider for its old browsers, so this
 * mirrors ROLE_CAPABILITIES' technicalDetails; a test keeps the two equal.
 */
export const showsTechnicalDetails = (role?: string | null): boolean =>
  role === 'ADMIN' || role === 'ADULT';
