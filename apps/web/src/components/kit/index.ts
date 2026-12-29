// Diseño nuevo (plan del 12/12): los componentes compartidos que usan las
// pantallas (PRs 4–6). Estilos en `src/styles/kit.css`, tokens en globals.css.
export {
  AnimatedList,
  type AnimatedListProps,
  AnimatedNumber,
  type AnimatedNumberProps,
} from "./AnimatedList";
export { Banner, type BannerItem, type BannerProps } from "./Banner";
export { BrandSurface } from "./BrandSurface";
export {
  Button,
  ButtonLink,
  type ButtonLinkProps,
  type ButtonProps,
  type ButtonState,
  type ButtonVariant,
} from "./Button";
export { CalendarPicker, type CalendarPickerProps } from "./CalendarPicker";
export { Chip, ChipGroup, type ChipGroupProps, type ChipOption, type ChipProps } from "./Chip";
export { ConfirmModal } from "./ConfirmModal";
export { type CornerChip, CornerChips } from "./CornerChips";
export { DragSheet } from "./DragSheet";
export { type FanCard, FanCards } from "./FanCards";
export {
  Field,
  type FieldControl,
  type FieldProps,
  focusFirstError,
  Input,
  type InputProps,
  Textarea,
  type TextareaProps,
} from "./Field";
export { KIT_ICON_NAMES, KitIcon, type KitIconName } from "./KitIcon";
export {
  ActionMenu,
  type ActionMenuProps,
  Menu,
  type MenuAction,
  type MenuEntry,
  type MenuProps,
  type MenuTriggerProps,
} from "./Menu";
export { appear, glint, type MotionName, motion, nudge, pop, vtName } from "./micro";
export {
  PASSWORD_REQUIREMENTS,
  PasswordField,
  type PasswordFieldProps,
  type PasswordRequirement,
} from "./PasswordField";
export { Popover, type PopoverProps, type PopoverTriggerProps } from "./Popover";
export { RepeatField, type RepeatFieldProps } from "./RepeatField";
export { Row, RowList, type RowListProps, type RowProps } from "./Row";
export { Segmented, type SegmentedOption } from "./Segmented";
export {
  Combobox,
  type ComboboxProps,
  Select,
  type SelectOption,
  type SelectProps,
} from "./Select";
export { type StackCard, StackCards } from "./StackCards";
export {
  EmptyState,
  type EmptyStateProps,
  LoadError,
  type LoadErrorProps,
  Meter,
  type MeterProps,
  Skeleton,
  type SkeletonProps,
} from "./States";
export { type SwipeAction, SwipeRow, type SwipeRowProps } from "./SwipeRow";
export {
  Disclosure,
  type DisclosureProps,
  type TabItem,
  Tabs,
  type TabsProps,
} from "./Tabs";
export { NodeField, type RedDensity, RedPattern, Trama, Waves, type WavesTone } from "./Textures";
export {
  DurationField,
  type DurationFieldProps,
  TimePicker,
  type TimePickerProps,
} from "./TimePicker";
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
export {
  Checkbox,
  type CheckboxProps,
  Radio,
  RadioGroup,
  type RadioGroupProps,
  type RadioProps,
  Switch,
  type SwitchProps,
} from "./Toggle";
export { Tooltip, type TooltipProps } from "./Tooltip";
export { useAnimatedDialog } from "./useAnimatedDialog";
export { type DiamondState, setDiamondLevel, YnaraDiamond } from "./YnaraDiamond";
