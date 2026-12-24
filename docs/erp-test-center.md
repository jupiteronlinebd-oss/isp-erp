# ERP tests and UAT reports

Open **Master Settings → Tests & UAT reports**. The same workspace is linked from Payment Gateways for authorized administrators. Opening it reads previously saved results. It does not start tests.

## বাংলা ব্যবহারবিধি

১. মডিউল বাছুন। পেমেন্টের ক্ষেত্রে Sandbox বা Production বাছুন। এটি পরীক্ষার পরিবেশ নির্ধারণ করে। মূল গেটওয়ের চালু অবস্থা বদলায় না।

২. নতুন সেশন বেছে প্রয়োজনীয় পরীক্ষা চালান। সংযোগ যাচাইয়ের আগে প্রোভাইডার ও পরিবেশ দেখে নিশ্চিত করুন। সংযোগের ফল পেমেন্টের প্রমাণ নয়।

৩. bKash V2-এর জন্য Checkout readiness দেখুন। Production-এ পরীক্ষামূলক গ্রাহকের কোড ও তিনটি আলাদা বিলের আইডি দিয়ে যোগ্যতা যাচাই করুন। এতে ২৪ ঘণ্টার অনুমতি চালু হয় না। মূল গেটওয়েতে অনুমোদন ও প্রত্যাহার আলাদা। অনিষ্পন্ন অর্ডার থাকলে পুরোনো রেকর্ড রাখুন। পুনরায় টাকা পাঠাবেন না।

৪. যেকোনো অনুমোদিত মডিউলের জন্য নিজের কেস তালিকা তৈরি করুন। আগের তালিকা কপি করে নতুন সংস্করণ রাখা যায়। হাতে লেখা পর্যবেক্ষণ ও সরাসরি যাচাই রিপোর্টে আলাদা দেখাবে।

৫. ইতিহাসে প্রয়োজনীয় ফল চিহ্নিত করে প্রিভিউ দেখুন। Print / PDF, TXT, Copy অথবা সমর্থিত ফোনে Share ব্যবহার করুন। প্রাপক আপনিই ঠিক করবেন। ERP স্বয়ংক্রিয়ভাবে মেইল পাঠায় না।

## What the evidence means

| Control | Evidence and boundaries |
| --- | --- |
| bKash connection | Existing authenticated connection request. A cached token is INFO only. A provider response can update the token cache and audit trail. |
| bKash readiness | Checks the profile, current mode, unresolved states, switch and selected merchant setup. Never changes them. A positive summary still requires customer-specific authorization. |
| bKash transaction review | Existing server records only. A live PASS requires the matching verified settlement, payment, invoice and credit. Query Payment remains in the original panel because it can settle an order. |
| Nagad and SSLCommerz | Use the selected saved profile and the existing signed Initialize or authenticated lookup. No amount is submitted by the connection control. |
| Nagad and upay records | Look up saved Sandbox verification by order ID. Use the provider module for checkout or verification. |
| PayBill, Rocket, webhook | Local Sandbox checks through the existing uniform adapter. No delivery claim. |
| Storage and activity | Table presence, backup prerequisites or previously recorded activity only. No live device polling, SMS dispatch, backup or restore. |
| Custom plans | Operator observations. A menu selection resolves against the current user's visible ERP navigation. No arbitrary endpoint or executable action can be stored. |

An unscoped tenant administrator is required. Existing provider feature, license, export and platform restrictions still apply. Plans use settings. Results use the ERP audit history and its retention policy. No new migration is required. A report contains a selected subset of one page and one environment. Custom labels stay internal. Do not enter sensitive information in labels. There is no public access link or automatic delivery.

For an authorized bKash business session use two distinct equal invoices with the same wallet within two minutes and a larger invoice above the test wallet balance. Check wrong OTP and cancellation with the provider. Keep the original order if a result is uncertain. Review the receipt and revoke access after the session. No UAT result grants public release.
