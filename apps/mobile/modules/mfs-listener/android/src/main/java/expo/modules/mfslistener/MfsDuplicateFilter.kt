package expo.modules.mfslistener

import java.text.Normalizer
import java.util.Locale

internal data class Receipt(val trxId:String, val amountMinor:Long, val mobile:String?, val reference:String, val invalidReference:Boolean)

internal object MfsDuplicateFilter {
  private val reject = Regex("""\b(?:otp|pin|passcode|password|verification\s+code|security\s+code|one[ -]time|debited|sent|reversal|reversed|refund|failed|unsuccessful|withdrawn|cash\s*out|paid\s+to)\b|ওটিপি|পিন|পাসওয়ার্ড|পাসওয়ার্ড|যাচাই\s*কোড|পাঠিয়েছেন|পাঠিয়েছেন|ফেরত|ব্যর্থ""",RegexOption.IGNORE_CASE)
  private const val inboundBn = "পেয়েছেন|পেয়েছেন|পেয়েছে|পেয়েছে|জমা\\s+হয়েছে|জমা\\s+হয়েছে|গ্রহণ\\s+করেছেন"
  private val inbound = Regex("""\b(?:received|credited|cash\s*in\s+(?:received|successful))\b|$inboundBn""",RegexOption.IGNORE_CASE)
  private const val amount = """(\d+(?:,\d{3})*(?:\.\d{1,2})?)(?![\d.,])"""
  private const val currency = """(?:\b(?:BDT|Tk|Taka)\.?\s*|৳\s*)"""
  private val afterAmount = Regex("""\b(?:received|credited)\b\s*$currency?$amount""",RegexOption.IGNORE_CASE)
  private val beforeAmount = Regex("""$currency$amount\s*(?:টাকা\s*)?(?:$inboundBn)""",RegexOption.IGNORE_CASE)
  private val labeledAmount = Regex("""(?:\bAmount\b|পরিমাণ)\s*[:=]\s*$currency?$amount""",RegexOption.IGNORE_CASE)
  private val transaction = Regex("""(?:\b(?:Trx\s*ID|Txn\s*ID|Transaction\s*ID)\b|ট্রানজেকশন\s*আইডি|ট্রান্সেকশন\s*আইডি)\s*[:=]?\s*([a-z0-9][a-z0-9._/-]{3,79})(?=$|[\s,;])""",RegexOption.IGNORE_CASE)
  private val refMarker = Regex("""\b(?:Reference|Ref)\b|রেফারেন্স""",RegexOption.IGNORE_CASE)
  private val ref = Regex("""(?:\b(?:Reference|Ref)\b|রেফারেন্স)\s*[:=]\s*([^;\r\n]*?)(?=\s+(?:Trx\s*ID|Txn\s*ID|Transaction\s*ID|Balance|Date|Time|Amount)\b|[;\r\n]|$)""",RegexOption.IGNORE_CASE)
  private const val phone = """(\+?8801[3-9]\d{8}|01[3-9]\d{8})"""
  private val senderPhone = Regex("""(?:\b(?:from|sender|payer)\b|প্রেরক|থেকে)\s*[:=]?\s*$phone(?!\d)""",RegexOption.IGNORE_CASE)
  private val bnPhone = Regex("""$phone\s*থেকে""")
  private val validRef = Regex("""[A-Za-z0-9+][A-Za-z0-9._/+ -]{0,63}""")
  fun sender(value: String): String? = value.trim().lowercase(Locale.ROOT).takeIf { it.matches(Regex("[a-z0-9][a-z0-9_-]{0,31}")) && !it.matches(Regex("[0-9]{8,}")) }
  fun parse(raw:String):Receipt? {
    if (raw.length !in 10..2048) return null
    val s = Normalizer.normalize(raw.map { if (it in '০'..'৯') '0'+(it-'০') else it }.joinToString(""), Normalizer.Form.NFKC)
    if (reject.containsMatchIn(s) || !inbound.containsMatchIn(s)) return null
    val amounts = listOf(afterAmount,beforeAmount,labeledAmount).flatMap { regex -> regex.findAll(s).map { it.groupValues[1].replace(",","") }.toList() }
    val value = amounts.map { number ->
      val parts = number.split('.')
      if (parts[0].length !in 1..8) return null
      val whole = parts[0].toLongOrNull() ?: return null
      whole*100+(parts.getOrNull(1)?.padEnd(2,'0')?.toLongOrNull()?:0L)
    }.distinct().singleOrNull()?.takeIf { it in 1L..10000000000L } ?: return null
    val trx = transaction.findAll(s).map { it.groupValues[1].uppercase(Locale.ROOT) }.distinct().toList().singleOrNull() ?: return null
    val refs = ref.findAll(s).map { it.groupValues[1].trim() }.distinct().toList()
    val reference = refs.singleOrNull().orEmpty()
    val invalid = (refs.isEmpty() && refMarker.containsMatchIn(s)) || refs.size>1 || (reference.isNotEmpty()&&!validRef.matches(reference))
    val mobiles = (senderPhone.findAll(s)+bnPhone.findAll(s)).map { it.groupValues[1].removePrefix("+").removePrefix("88") }.distinct().toList()
    return Receipt(trx,value,if(invalid||reference.isNotEmpty())null else mobiles.singleOrNull(),if(invalid)"" else reference,invalid)
  }
}
