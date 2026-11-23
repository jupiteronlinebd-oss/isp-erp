import type {CSSProperties} from "react";
import type {UiLoginDesign} from "./ui-types";

export function loginDesignVariables(design:UiLoginDesign):CSSProperties {
 const {backdrop,panel,typeface,inputs,submitButton:button}=design;
 const global=backdrop.paletteSource==="global";
 const color=(token:string,local:string)=>global?`var(--erp-${token},${local})`:local;
 const buttonStart=color("button",button.buttonColor);
 return {
  "--auth-bg":color("background",backdrop.backgroundColor),"--auth-end":color("secondary",backdrop.backgroundEnd),
  "--auth-panel":color("card",panel.cardColor),"--auth-ink":color("text",panel.cardText),"--auth-link":color("primary",panel.linkColor),"--auth-border":color("border",panel.borderColor),
  "--auth-width":panel.cardWidth+"px","--auth-pad":panel.cardPadding+"px","--auth-radius":panel.cardRadius+"px","--auth-logo":panel.logoSize+"px",
  "--auth-font":global?`var(--erp-font,${typeface.fontFamily})`:typeface.fontFamily,
  "--auth-heading":global?`var(--erp-heading-size,${typeface.headingSize}px)`:typeface.headingSize+"px",
  "--auth-body":global?`var(--erp-body-size,${typeface.bodySize}px)`:typeface.bodySize+"px",
  "--auth-weight":global?`var(--erp-body-weight,${typeface.fontWeight})`:typeface.fontWeight,"--auth-heading-weight":global?`var(--erp-heading-weight,${typeface.headingWeight})`:typeface.headingWeight,
  "--auth-field":color("card",inputs.fieldColor),"--auth-field-ink":color("text",inputs.fieldText),"--auth-field-border":color("border",inputs.fieldBorder),
  "--auth-field-h":inputs.fieldHeight+"px","--auth-field-r":inputs.fieldRadius+"px",
  "--auth-submit":button.buttonStyle==="solid"?buttonStart:`linear-gradient(105deg,${buttonStart},${color("secondary",button.buttonEnd)})`,
  "--auth-submit-ink":color("buttonText",button.buttonText),"--auth-submit-h":button.buttonHeight+"px","--auth-submit-w":button.buttonWidth+"%",
  "--auth-submit-r":button.buttonRadius+"px","--auth-submit-size":button.buttonSize+"px","--auth-submit-weight":button.buttonWeight,
 } as CSSProperties;
}
