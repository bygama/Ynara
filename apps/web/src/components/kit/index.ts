// Diseño nuevo (plan del 12/12): los componentes compartidos que usan las
// pantallas (PRs 4–6). Estilos en `src/styles/kit.css`, tokens en globals.css.
export { BrandSurface } from "./BrandSurface";
export { ConfirmModal } from "./ConfirmModal";
export { type CornerChip, CornerChips } from "./CornerChips";
export { DragSheet } from "./DragSheet";
export { type FanCard, FanCards } from "./FanCards";
export { KIT_ICON_NAMES, KitIcon, type KitIconName } from "./KitIcon";
export { appear, glint, type MotionName, motion, pop, vtName } from "./micro";
export { Segmented, type SegmentedOption } from "./Segmented";
export { type StackCard, StackCards } from "./StackCards";
export { NodeField, type RedDensity, RedPattern, Trama, Waves, type WavesTone } from "./Textures";
export {
  TOAST_ACTION_LIFE_MS,
  TOAST_LIFE_MS,
  TOAST_STACK,
  type ToastAction,
  type ToastHandle,
  type ToastOptions,
  ToastProvider,
  useHasToastProvider,
  useToast,
} from "./ToastStack";
export { useAnimatedDialog } from "./useAnimatedDialog";
export { type DiamondState, setDiamondLevel, YnaraDiamond } from "./YnaraDiamond";
