/**
 * The app's styled layer: every control and presentation piece the features
 * compose. Components wrap the matching `nsh/base` element where one exists, take
 * their look from the theme and motion tokens, and are imported from `./ui` by
 * features.
 */

export { Icon, IconGlyph } from "./icon";
export { Button, IconButton } from "./button";
export type { ButtonSize, ButtonVariant } from "./button";
export { MONO_FONT, PiMark, ProjectMark } from "./mark";
export { WorkingSpinner } from "./spinner";
export { SectionHeader } from "./section-header";
export { Menu, MenuItem, MenuSeparator } from "./menu";
export { Input, Field } from "./input";
export { Select } from "./select";
export type { SelectItem, SelectProps } from "./select";
export { Popover } from "./popover";
export { Tooltip, tip } from "./tooltip";
export { Dialog, DialogAction } from "./dialog";
export { Badge, Empty, Separator, Surface } from "./surface";
export type { BadgeTone } from "./surface";
export { PanelTabs, PanelTab } from "./tabs";
export { focusRing } from "./focus";
export * from "./settings";
