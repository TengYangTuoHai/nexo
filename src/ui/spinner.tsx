/** The arc that turns while something is running. */

import { cleanup, createMotion } from "nsh";
import { Icon } from "./icon";
import spinnerIcon from "../../assets/icons/spinner.svg";

/** nsh's `spin` loop bound to the image, made where the spinner is drawn, so it
 * turns only while that view exists and stops when it goes. A reader who asked
 * for less motion gets the arc still, which is why the row also says the state
 * in words. */
export function WorkingSpinner(props: { size: number; tint: string; testID?: string }) {
  const motion = createMotion();
  void motion.play("spin");
  cleanup(() => motion.stop());
  return <Icon testID={props.testID} src={spinnerIcon} size={props.size} tint={props.tint} style={motion.style} />;
}
