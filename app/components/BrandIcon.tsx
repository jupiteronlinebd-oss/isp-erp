import { useUiLanguage } from "../lib/use-ui-language";
import "../styles/brand-icon.css";

export type BrandName = "whatsapp" | "bkash" | "nagad" | "cash";

// Vendored vector geometry from Simple Icons, Arcticons and Bootstrap Icons.
// Sources, hashes, attribution and licenses: /brand-icons-NOTICE.txt.
// Rendering uses local SVG elements; there are no remote images or icon scripts.
const marks: Record<BrandName, { viewBox: string; elements: { kind: string; value: string }[] }> = {
  "whatsapp": {
    "viewBox": "0 0 24 24",
    "elements": [
      {
        "kind": "path",
        "value": "M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z"
      }
    ]
  },
  "bkash": {
    "viewBox": "0 0 48 48",
    "elements": [
      {
        "kind": "path",
        "value": "M22.9814,8.6317s-4.1632,14.704-3.8089,14.704,16.4755,2.923,16.4755,2.923Z"
      },
      {
        "kind": "polyline",
        "value": "22.981 8.632 6.329 6.152 19.172 23.336 21.387 33.522 35.648 26.259 39.368 17.445 30.393 18.946"
      },
      {
        "kind": "polyline",
        "value": "37.929 20.855 43 20.855 39.368 17.445"
      },
      {
        "kind": "polyline",
        "value": "21.387 33.522 21.741 35.427 13.725 41.848 19.172 23.336"
      },
      {
        "kind": "polyline",
        "value": "35.648 26.259 35.117 29.138 22.848 32.778"
      },
      {
        "kind": "polyline",
        "value": "8.455 8.997 5 8.997 16.044 19.15"
      }
    ]
  },
  "nagad": {
    "viewBox": "0 0 48 48",
    "elements": [
      {
        "kind": "path",
        "value": "M18.8808,6.3975A19.3468,19.3468,0,1,0,42.3963,19.3847"
      },
      {
        "kind": "path",
        "value": "M14.9194,25.893C14.8584,21.68,17.4842,13.8021,26.4,9.955L22.7968,3.5432C17.4231,6.169,10.2174,15.2066,14.9194,25.893Z"
      },
      {
        "kind": "path",
        "value": "M22.136,12.4087a16.7784,16.7784,0,0,0-2.9215,8.8424c1.8394-3.7912,7.7259-9.6477,17.4192-9.0767l-.3362-7.347A17.9936,17.9936,0,0,0,25.6848,8.683"
      },
      {
        "kind": "path",
        "value": "M34.4651,12.1527A16.506,16.506,0,0,0,23.896,20.28c3.3473-2.56,11.238-5.1453,19.64-.2781l3.0022-6.7141a17.7464,17.7464,0,0,0-9.9239-1.5322"
      },
      {
        "kind": "path",
        "value": "M13.4377,20.0692a11.6039,11.6039,0,1,0,19.0467-2.7711"
      }
    ]
  },
  "cash": {
    "viewBox": "0 0 16 16",
    "elements": [
      {
        "kind": "path",
        "value": "M1 3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1zm7 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4"
      },
      {
        "kind": "path",
        "value": "M0 5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H1a1 1 0 0 1-1-1zm3 0a2 2 0 0 1-2 2v4a2 2 0 0 1 2 2h10a2 2 0 0 1 2-2V7a2 2 0 0 1-2-2z"
      }
    ]
  }
};

const credits: Record<BrandName, string> = {
  whatsapp: "WhatsApp icon by Simple Icons contributors, CC0 1.0. https://github.com/simple-icons/simple-icons/blob/develop/icons/whatsapp.svg",
  bkash: "bKash line icon by Arcticons Team and contributors, CC BY-SA 4.0. https://github.com/Arcticons-Team/Arcticons/blob/main/icons/white/bkash.svg",
  nagad: "Nagad line icon by Arcticons Team and contributors, CC BY-SA 4.0. https://github.com/Arcticons-Team/Arcticons/blob/main/icons/white/nagad.svg",
  cash: "Cash stack icon by Bootstrap Authors, MIT. https://github.com/twbs/icons/blob/main/icons/cash-stack.svg",
};

/** Decorative brand mark. Its surrounding link or visible label supplies the accessible name. */
export function BrandIcon({ brand, className = "" }: { brand: BrandName; className?: string }) {
  const mark = marks[brand];
  if (!mark) return null;
  return <svg className={`brand-icon brand-icon--${brand} ${className}`.trim()} data-brand={brand}
    viewBox={mark.viewBox} aria-hidden="true" focusable="false">
    <metadata>{credits[brand] + " Geometry unchanged; local color/stroke styling. License details: /brand-icons-NOTICE.txt"}</metadata>
    {mark.elements.map((element, index) => element.kind === "polyline"
      ? <polyline key={index} points={element.value} />
      : <path key={index} d={element.value} />)}
  </svg>;
}

const methodNames: Record<string, string> = {
  cash: "Cash", bkash: "bKash", nagad: "Nagad", rocket: "Rocket", bank: "Bank",
  bank_transfer: "Bank Transfer", sslcommerz: "SSLCommerz", manual_send_money: "Manual Send Money", other: "Other",
};

/** Actual recorded/selected method; unknown methods keep their text without an invented logo. */
export function PaymentMethodBadge({ method, className = "", iconOnly = false }: { method?: string | null; className?: string; iconOnly?: boolean }) {
  const { t } = useUiLanguage();
  const value = String(method || "").trim();
  const key = value.toLowerCase();
  const brand: BrandName | undefined = key === "bkash" || key === "nagad" || key === "cash" ? key : undefined;
  const label = methodNames[key] || value || "Not recorded";
  return <span className={`payment-method-badge ${iconOnly?"payment-method-icon-only":""} ${className}`.trim()} data-payment-method={key || "unknown"} title={iconOnly?t(label):undefined} role={iconOnly?"img":undefined} aria-label={iconOnly?t(label):undefined}>
    {brand && <BrandIcon brand={brand} />}
    {iconOnly?(brand?null:<span aria-hidden="true">◈</span>):<span>{t(label)}</span>}
  </span>;
}
