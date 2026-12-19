const token = localStorage.getItem("authToken");
const $ = (id) => document.getElementById(id);
const faNumber = (value, decimals = 0) => {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return "—";
  return n.toLocaleString("fa-IR", { maximumFractionDigits: decimals, minimumFractionDigits: decimals });
};
const money = (value) => `${faNumber(value)} تومان`;
const typeNames = { ASSET: "دارایی", LIABILITY: "بدهی", EQUITY: "سرمایه", REVENUE: "درآمد", EXPENSE: "هزینه" };
const sourceNames = { BUY: "خرید", SELL: "فروش", DEPOSIT: "واریز", WITHDRAW: "برداشت", OPENING_BALANCE: "سند افتتاحیه" };

function setPill(id, ok, yes = "تأیید", no = "مغایرت") {
  const el = $(id);
  el.textContent = ok ? yes : no;
  el.className = `pill ${ok ? "ok" : "bad"}`;
}

async function loadReport() {
  if (!token) {
    $("alert").className = "alert error";
    $("alert").textContent = "توکن ورود پیدا نشد. ابتدا با حساب ادمین وارد شوید.";
    return;
  }
  const button = $("refresh-btn");
  button.disabled = true;
  try {
    const response = await fetch("/admin/accounting/report", { headers: { Authorization: `Bearer ${token}` } });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(response.status === 403 ? "این حساب دسترسی مشاهده حسابداری را ندارد." : (data.message || `خطای سرور: ${response.status}`));
    render(data.report);
  } catch (error) {
    $("alert").className = "alert error";
    $("alert").textContent = error.message || "دریافت گزارش ناموفق بود.";
  } finally {
    button.disabled = false;
  }
}

function render(report) {
  const tb = report.trialBalance;
  const fp = report.financialPosition;
  const wr = report.walletReconciliation;
  $("total-debit").textContent = faNumber(tb.totalDebitToman);
  $("total-credit").textContent = faNumber(tb.totalCreditToman);
  $("trial-difference").textContent = faNumber(tb.differenceToman);
  $("trial-status").textContent = tb.isBalanced ? "متوازن" : "نامتوازن";
  setPill("equation-status", fp.accountingEquationBalanced, "معادله متوازن", "معادله نامتوازن");
  $("assets").textContent = money(fp.totalAssetsToman);
  $("liabilities").textContent = money(fp.totalLiabilitiesToman);
  $("equity").textContent = money(fp.registeredEquityToman);
  $("revenue").textContent = money(fp.totalRevenueToman);
  $("expenses").textContent = money(fp.totalExpensesToman);
  $("profit").textContent = money(fp.netProfitToman);
  const net = Number(fp.netPositionToman);
  const netText = `${net > 0 ? "مازاد دارایی" : net < 0 ? "مازاد بدهی" : "برابر"} — ${money(Math.abs(net))}`;
  $("net-position").textContent = netText;
  setPill("wallet-status", wr.isMatched, "کیف پول‌ها منطبق", "مغایرت کیف پول");
  $("wallet-count").textContent = faNumber(wr.walletCount);
  $("wallet-toman").textContent = money(wr.totalWalletToman);
  $("ledger-toman").textContent = money(wr.tomanLiabilityLedger);
  $("diff-toman").textContent = money(wr.tomanDifference);
  $("wallet-usdt").textContent = `${faNumber(wr.totalWalletUSDT, 6)} USDT`;
  $("ledger-usdt").textContent = `${faNumber(wr.usdtLiabilityLedger, 6)} USDT`;
  $("diff-usdt").textContent = `${faNumber(wr.usdtDifference, 6)} USDT`;

  $("accounts-body").innerHTML = (report.accounts || []).map((a) => `<tr>
    <td>${escapeHtml(a.code)}</td><td>${escapeHtml(a.name)}</td><td>${typeNames[a.type] || escapeHtml(a.type)}</td><td>${escapeHtml(a.currency)}</td>
    <td>${faNumber(a.totalDebitToman)}</td><td>${faNumber(a.totalCreditToman)}</td><td>${faNumber(a.balanceToman)}</td>
    <td>${a.balanceSide === "ZERO" ? "صفر" : a.balanceSide === "DEBIT" ? "بدهکار" : "بستانکار"}</td>
    <td>${a.isNormalBalance ? "عادی" : "غیرعادی"}</td></tr>`).join("") || '<tr><td colspan="9" class="empty">حسابی ثبت نشده است.</td></tr>';

  $("journal-body").innerHTML = (report.journalSummary || []).map((j) => `<tr><td>${sourceNames[j.sourceType] || escapeHtml(j.sourceType)}</td><td>${faNumber(j.count)}</td><td>${faNumber(j.totalDebitToman)}</td><td>${faNumber(j.totalCreditToman)}</td></tr>`).join("") || '<tr><td colspan="4" class="empty">سندی وجود ندارد.</td></tr>';
  $("recent-entries").innerHTML = (report.recentEntries || []).map((e) => `<div class="entry"><strong>${sourceNames[e.sourceType] || escapeHtml(e.sourceType)} — ${escapeHtml(e.description)}</strong><p>${new Date(e.createdAt).toLocaleString("fa-IR")}</p><p class="amount">بدهکار ${faNumber(e.totalDebitToman)} | بستانکار ${faNumber(e.totalCreditToman)} تومان</p></div>`).join("") || '<p class="empty">سندی وجود ندارد.</p>';
  const allOk = tb.isBalanced && fp.accountingEquationBalanced && wr.isMatched;
  $("alert").className = `alert ${allOk ? "success" : "warning"}`;
  $("alert").textContent = allOk ? "تراز آزمایشی، معادله حسابداری و تطبیق کیف پول‌ها همگی تأیید شدند." : "مغایرت شناسایی شد. وضعیت تراز، معادله حسابداری و تطبیق کیف پول‌ها را بررسی کنید.";
  $("updated-at").textContent = `آخرین بروزرسانی: ${new Date().toLocaleString("fa-IR")}`;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

$("refresh-btn").addEventListener("click", loadReport);
loadReport();
