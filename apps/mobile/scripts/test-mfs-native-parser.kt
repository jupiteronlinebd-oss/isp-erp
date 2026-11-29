package expo.modules.mfslistener

fun main() {
  val received=MfsDuplicateFilter.parse("Payment received BDT 1,250.25 from +8801712345678 Ref: DEMO1; TrxID AB123")
  check(received==Receipt("AB123",125025,null,"DEMO1",false))
  val bengali=MfsDuplicateFilter.parse("৳৫০০ টাকা পেয়েছেন ০১৭১২৩৪৫৬৭৮ থেকে; ট্রানজেকশন আইডি AB567")
  check(bengali==Receipt("AB567",50000,"01712345678","",false))
  check(MfsDuplicateFilter.parse("Received Tk 125 from 01712345678 Ref !; Trx ID TEST42")?.invalidReference==true)
  check(MfsDuplicateFilter.parse("Received Tk 125 from 01712345678 Ref: ; Trx ID TEST42")?.invalidReference==false)
  for (bad in listOf("OTP: 889001", "security code: 4400", "পিন: ১১২২", "PIN 1234", "পাসওয়ার্ড 9999", "debited", "refund")) {
    check(MfsDuplicateFilter.parse("Received BDT 125 TrxID AB123; $bad")==null)
  }
  check(MfsDuplicateFilter.parse("Received BDT 125 Amount: 200 TrxID AB123")==null)
  check(MfsDuplicateFilter.parse("Received BDT 125 TrxID AB123; TxnID AB456")==null)
  check(MfsDuplicateFilter.sender("  bKaSh ")=="bkash")
  check(MfsDuplicateFilter.sender("+8801712345678")==null)
  println("MFS Kotlin parser fixtures passed")
}
