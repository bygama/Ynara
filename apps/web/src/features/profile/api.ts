// Re-export desde @ynara/core (ADR-012): los hooks de data del perfil se
// comparten con mobile. Se mantiene `@/features/profile/api` como superficie
// estable para los componentes de esta feature.

export type {
  AccountDeleteRequest,
  AccountExport,
  AccountExportResult,
  DeleteChallengeOut,
  UserOut,
  UserUpdate,
} from "@ynara/core/features/profile";
export {
  DELETE_CHALLENGE_REFRESH_MS,
  DELETE_CHALLENGE_TTL_MS,
  useAccountExport,
  useChangePassword,
  useDeleteAccount,
  useDeleteChallenge,
  useMe,
  usePasswordChallenge,
  useRevokeOtherSessions,
  useSetPassword,
  useUpdateMe,
  useUpdatePreferences,
} from "@ynara/core/features/profile";
