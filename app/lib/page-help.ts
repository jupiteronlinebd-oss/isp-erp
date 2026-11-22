type Copy = readonly [en:string, bn:string];
export const guideCopy = {
  list: ["Find a customer, then use the action in their row. The columns and menus follow this list’s saved layout.", "গ্রাহক খুঁজে তাঁর সারির অ্যাকশন বেছে নিন। এই তালিকার সেটিংস অনুযায়ী কলাম ও মেনু সাজানো থাকে।"],
  collection: ["Choose a date range to review receipts. The totals above the table follow the active filters.", "তারিখ বেছে আদায়ের রেকর্ড দেখুন। ফিল্টার বদলালে উপরের মোট হিসাবও বদলায়।"],
  receive: ["Match the customer code and invoice, then check the amount and payment method before submitting the collection.", "গ্রাহকের কোড ও ইনভয়েস মিলিয়ে নিন। আদায় জমা দেওয়ার আগে টাকার পরিমাণ ও পেমেন্ট পদ্ধতি দেখুন।"],
  customer: ["Complete the required fields in each section. Follow the message under a field to correct it before saving.", "প্রতিটি অংশের তারকাচিহ্নিত ঘর পূরণ করুন। কোনো ঘরে ভুল হলে সেটির নিচের বার্তা দেখে ঠিক করে সংরক্ষণ করুন।"],
  layout: ["Choose a column or action to change its label, visibility, order, appearance or location. Save to apply the changes to this list.", "কলাম বা অ্যাকশন বেছে নাম, দৃশ্যমানতা, ক্রম, রং বা অবস্থান বদলান। এই তালিকায় পরিবর্তন কার্যকর করতে সংরক্ষণ করুন।"],
  dashboard: ["Use the cards to review today’s activity. An available detail link opens the underlying records.", "কার্ডে আজকের কাজের সারাংশ দেখুন। যে কার্ডে বিস্তারিত লিংক আছে, সেখান থেকে সংশ্লিষ্ট রেকর্ড খুলুন।"],
  subscription: ["Enter the software provider’s CRM login address to make the subscription link available in the header.", "সফটওয়্যার সরবরাহকারীর CRM লগইন ঠিকানা দিয়ে সাবস্ক্রিপশন চালু করলে উপরে তার লিংক দেখা যাবে।"],
  profile: ["Choose a profile section to see its details and available changes.", "প্রোফাইলের যে অংশটি দেখতে বা বদলাতে চান, সেই ট্যাব খুলুন।"],
  login: ["Use the account details requested on this screen to access your account.", "এই পেজে চাওয়া অ্যাকাউন্টের তথ্য দিয়ে প্রবেশ করুন।"],
  generic: ["This guide describes the options available on the current screen.", "এই পেজে বর্তমানে যে অপশনগুলো ব্যবহার করা যায়, সেগুলোর কাজ নিচে দেওয়া আছে।"],
} satisfies Record<string,Copy>;

export function guideIntro(path:string, receive:boolean):Copy {
  if(receive)return guideCopy.receive;
  if(path==="/")return guideCopy.dashboard;
  if(path==="/customers"||path==="/billing/list")return guideCopy.list;
  if(path==="/billing/collections")return guideCopy.collection;
  if(path==="/customers/new"||/^\/customers\/[^/]+\/edit$/.test(path))return guideCopy.customer;
  if(path.startsWith("/settings/list-layout/"))return guideCopy.layout;
  if(path==="/settings/software-subscription")return guideCopy.subscription;
  if(path==="/my-profile"||/^\/customers\/\d+$/.test(path))return guideCopy.profile;
  if(path.endsWith("/login"))return guideCopy.login;
  return guideCopy.generic;
}

const descriptions: [RegExp,Copy][] = [
  [/collected bills/,["Review receipts entered by staff for the chosen period.","বেছে নেওয়া সময়ের মধ্যে কর্মীদের নথিভুক্ত আদায় দেখুন।"]],
  [/webhook payment/,["Open the history of payments reported by a gateway callback.","গেটওয়ের স্বয়ংক্রিয় বার্তায় জানানো পেমেন্টের ইতিহাস খুলুন।"]],
  [/paybill payment/,["Open the history of customer paybill transactions.","গ্রাহকের পেবিল লেনদেনের ইতিহাস খুলুন।"]],
  [/received.by|approved.by|entry.by|created.by/,["Choose the staff member associated with these records.","যে কর্মীর সংশ্লিষ্ট রেকর্ড দেখতে চান তাঁকে বেছে নিন।"]],
  [/paid clients|due invoices|extended|পরিশোধিত গ্রাহক/,["Filter the billing list to customers with this status.","এই অবস্থার গ্রাহকদের বিলিং তালিকায় দেখুন।"]],
  [/transaction status|trans\. status/,["Limit the ledger to transactions in the selected state.","বেছে নেওয়া অবস্থার লেনদেনগুলো খাতায় দেখুন।"]],
  [/reference|transaction id/,["Enter the payment reference so the receipt can be matched later.","পরে আদায় মেলানোর জন্য লেনদেনের রেফারেন্স লিখুন।"]],
  [/invoice \*|^invoice$/,["Select the outstanding invoice to which this payment belongs.","যে বকেয়া ইনভয়েসের বিপরীতে টাকা আদায় করছেন সেটি বেছে নিন।"]],
  [/received amount/,["Enter the amount actually received from the payer.","পরিশোধকারীর কাছ থেকে বাস্তবে যত টাকা পেয়েছেন তা লিখুন।"]],
  [/joining date/,["Choose the date the customer joined the service.","গ্রাহক যে তারিখে সেবায় যোগ দিয়েছেন তা বেছে নিন।"]],
  [/expire date/,["Choose the date on which this connection expires.","সংযোগের মেয়াদ শেষ হওয়ার তারিখ বেছে নিন।"]],
  [/connected by/,["Select the staff who set up this customer’s connection.","যে কর্মীরা সংযোগটি চালু করেছেন তাঁদের বেছে নিন।"]],
  [/receive-bill|^(paid|pay)$|receive bill|bill receive/,["Open the bill receive form for the selected customer. Check the invoice before entering a payment.","নির্বাচিত গ্রাহকের বিল গ্রহণ ফর্ম খুলুন। টাকা দেওয়ার আগে ইনভয়েস মিলিয়ে নিন।"]],
  [/columns$|column visibility/,["Choose the columns you want to see in this list.","তালিকায় যে কলামগুলো দেখতে চান সেগুলো বেছে নিন।"]],
  [/customize list|(?:clients|billing)-settings/,["Set the default columns, button locations, colors and permissions for this list.","এই তালিকার ডিফল্ট কলাম, বোতামের অবস্থান, রং ও অনুমতি ঠিক করুন।"]],
  [/row-actions|^action$/,["Open the menu in a customer’s row to see the actions available for that customer.","গ্রাহকের সারির মেনু খুললে তাঁর জন্য উপলভ্য কাজগুলো দেখা যাবে।"]],
  [/approve|অনুমোদন/,["Review the selected entries and their amounts before confirming approval.","অনুমোদন নিশ্চিত করার আগে নির্বাচিত রেকর্ড ও টাকার পরিমাণ মিলিয়ে নিন।"]],
  [/reject|প্রত্যাখ্যান/,["Review the pending entries and give the reason when rejecting them.","অপেক্ষমাণ রেকর্ড যাচাই করুন এবং প্রত্যাখ্যানের কারণ লিখুন।"]],
  [/csv|excel|export|এক্সপোর্ট/,["Download the records included by the current export option.","এই এক্সপোর্ট অপশনে অন্তর্ভুক্ত রেকর্ডগুলো ফাইলে নামান।"]],
  [/print|pdf|প্রিন্ট/,["Open the print view to print or save a PDF.","প্রিন্ট ভিউ খুলে প্রিন্ট করুন অথবা PDF সংরক্ষণ করুন।"]],
  [/filter|ফিল্টার/,["Set the criteria for the records you want to see.","কোন রেকর্ডগুলো দেখতে চান তার শর্ত বেছে নিন।"]],
  [/search|খুঁজ|অনুসন্ধান/,["Enter a term to narrow the matching results.","মিল থাকা ফলাফল খুঁজতে শব্দ বা কোড লিখুন।"]],
  [/^from$|^to$|from date|to date/,["Set one end of the date range shown in the results.","ফলাফলে কোন তারিখ থেকে বা পর্যন্ত দেখাবে তা ঠিক করুন।"]],
  [/payment.method|^method$/,["Choose how the payment was made.","কোন মাধ্যমে টাকা আদায় হয়েছে তা বেছে নিন।"]],
  [/billing.start.month/,["Choose the first month for billing this connection.","এই সংযোগের বিল যে মাস থেকে শুরু হবে তা বেছে নিন।"]],
  [/monthly.bill/,["Check the monthly amount for the package and adjust it if the field is editable.","প্যাকেজ অনুযায়ী মাসিক বিল মিলিয়ে নিন। ঘরটি সম্পাদনাযোগ্য হলে প্রয়োজনে বদলান।"]],
  [/discount|ছাড়/,["Enter the discount to apply to this bill.","এই বিলে যত টাকা ছাড় প্রযোজ্য তা লিখুন।"]],
  [/refresh|রিফ্রেশ/,["Reload the records shown on this page.","এই পেজের রেকর্ডগুলো আবার লোড করুন।"]],
  [/save|সংরক্ষণ/,["Review the changes and save the form.","পরিবর্তন মিলিয়ে ফর্মটি সংরক্ষণ করুন।"]],
  [/clear|reset|রিসেট/,["Clear the current selection or restore this control’s defaults.","বর্তমান নির্বাচন মুছুন বা এই অপশনের ডিফল্ট মান ফিরিয়ে আনুন।"]],
];
const basic = {
  date:["Choose a calendar date.","ক্যালেন্ডার থেকে তারিখ বেছে নিন।"],
  file:["Choose the file to attach to this record.","এই রেকর্ডে যুক্ত করার ফাইল বেছে নিন।"],
  checkbox:["Check or uncheck this option.","প্রয়োজন অনুযায়ী টিক দিন বা তুলে নিন।"],
  select:["Choose one of the available values.","দেওয়া মানগুলো থেকে একটি বেছে নিন।"],
  field:["Enter the information requested in this field.","এই ঘরে চাওয়া তথ্য লিখুন।"],
  summary:["Expand this section to see its options.","এই অংশ খুলে এর অপশনগুলো দেখুন।"],
  link:["Open the linked page or section.","সংশ্লিষ্ট পেজ বা অংশ খুলুন।"],
  button:["Choose this action on the current screen.","এই কাজটি করতে পেজের একই নামের বোতাম বেছে নিন।"],
} satisfies Record<string,Copy>;
export type HelpKind=keyof typeof basic;
export function optionHelp(key:string,kind:HelpKind):Copy {
  return descriptions.find(([pattern])=>pattern.test(key.toLowerCase()))?.[1] || basic[kind];
}
