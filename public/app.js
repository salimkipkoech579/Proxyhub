const plansGrid = document.getElementById("plansGrid");
const dialog = document.getElementById("checkoutDialog");
const signInDialog = document.getElementById("signInDialog");
const checkoutForm = document.getElementById("checkoutForm");
const checkoutMessage = document.getElementById("checkoutMessage");
const payButton = document.getElementById("payButton");
const paymentMethodsContainer = document.getElementById("paymentMethods");
const mpesaPhoneField = document.getElementById("mpesaPhoneField");
const authButton = document.getElementById("authButton");
const accountStatus = document.getElementById("accountStatus");
const requestCodeForm = document.getElementById("requestCodeForm");
const verifyCodeForm = document.getElementById("verifyCodeForm");
let paymentMethods = [];
let currentCustomer = null;
let pendingPlan = null;
let activeOrderId = null;
let proxyProducts = [];
let proxyOrders = [];
let walletBalance = 0;
let kesPerUsd = null;
document.getElementById("footerYear").textContent = new Date().getFullYear();
document.getElementById("year").textContent = new Date().getFullYear();

function money(value) {
  return new Intl.NumberFormat("en-KE", { style: "currency", currency: "KES", maximumFractionDigits: 0 }).format(value);
}
function usdMoney(value) {
  return value == null ? "USD price unavailable" : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value);
}
async function requestJson(url, options = {}) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "The request could not be completed.");
  return data;
}
function setView(view) {
  document.querySelectorAll(".page-view").forEach(section => section.classList.toggle("active", section.id === `view-${view}`));
  document.querySelectorAll(".sidebar-nav .nav-link").forEach(button => button.classList.toggle("active", button.dataset.view === view));
  document.getElementById("sidebar").classList.remove("mobile-open");
  if (view === "dashboard" || view === "orders" || view === "wallet") void loadCustomerWorkspace();
  if (view === "notifications") void loadNotifications();
  if (view === "support") void loadTickets();
}
function productPrice(product) {
  return kesPerUsd ? product.priceKes / kesPerUsd : null;
}
function renderProxyOffers(products, container, categoryId = "") {
  const countryId = categoryId ? document.getElementById("categoryCountryFilter").value : document.getElementById("countryFilter").value;
  const search = categoryId ? "" : document.getElementById("catalogSearch").value.trim().toLowerCase();
  const sort = categoryId ? document.getElementById("categorySortFilter").value : document.getElementById("sortFilter").value;
  const priceRange = categoryId ? "" : document.getElementById("priceFilter").value;
  let matches = products.filter(product =>
    (!categoryId || product.categoryId === categoryId) &&
    (!countryId || product.countryId === countryId) &&
    (!search || `${product.category} ${product.country} ${product.type}`.toLowerCase().includes(search)) &&
    (!priceRange || productPrice(product) == null ||
      (priceRange === "under5" && productPrice(product) < 5) ||
      (priceRange === "5to10" && productPrice(product) >= 5 && productPrice(product) <= 10) ||
      (priceRange === "over10" && productPrice(product) > 10))
  );
  if (sort === "price-low") matches = matches.slice().sort((a, b) => a.priceKes - b.priceKes);
  if (sort === "price-high") matches = matches.slice().sort((a, b) => b.priceKes - a.priceKes);
  const count = document.getElementById("catalogCount");
  if (!categoryId && count) count.textContent = `${matches.length} proxy offers`;
  if (!matches.length) {
    container.innerHTML = '<div class="empty-state">No packages match those filters. Try another location or search.</div>';
    return;
  }
  container.innerHTML = matches.map(product => `
    <article class="proxy-card">
      <div class="proxy-card-top"><span class="proxy-icon">${escapeHtml(product.countryId.slice(0, 2).toUpperCase())}</span><span class="availability"><i></i> Orderable</span></div>
      <span class="proxy-category-label">${escapeHtml(product.category)}</span>
      <h3>${escapeHtml(product.country)} ${escapeHtml(product.type)}</h3>
      <p class="proxy-card-description">30-day package · ${escapeHtml(product.rotation)}</p>
      <div class="proxy-price">${usdMoney(productPrice(product))}<small> / 30 days</small></div>
      <div class="proxy-local-price">${money(product.priceKes)} wallet balance</div>
      <ul class="proxy-features">${product.features.map(feature => `<li>${escapeHtml(feature)}</li>`).join("")}<li>${escapeHtml(product.authentication)}</li></ul>
      <button class="btn btn-primary full" data-buy-product="${escapeHtml(product.id)}">Buy with wallet</button>
      <small class="fulfillment-note">Assigned by ProxyHub operations after checkout.</small>
    </article>`).join("");
}
function renderCategoryTiles(products) {
  const categories = [...new Map(products.map(product => [product.categoryId, product])).values()];
  document.getElementById("categoryTiles").innerHTML = categories.map(product => `
    <button class="category-tile" data-category="${escapeHtml(product.categoryId)}"><span class="category-dot dot-blue"></span><b>${escapeHtml(product.category)}</b><small>${products.filter(item => item.categoryId === product.categoryId).length} locations available</small><span class="tile-arrow">↗</span></button>`).join("");
}
function renderLedger(ledger) {
  if (!ledger.length) return '<div class="empty-state">No wallet transactions yet.</div>';
  return ledger.map(item => `
    <div class="activity-row"><span class="activity-icon ${item.status && item.status !== "PAID" ? "amber-icon" : item.amountKes >= 0 ? "credit-icon" : "debit-icon"}">${item.status && item.status !== "PAID" ? "◷" : item.amountKes >= 0 ? "＋" : "−"}</span><div class="activity-copy"><b>${escapeHtml(item.description)}</b><small>${escapeHtml(item.reference)} · ${new Date(item.createdAt).toLocaleString()}</small></div><strong class="${item.amountKes > 0 && !item.status ? "positive-amount" : ""}">${item.displayAmount || `${item.amountKes > 0 ? "+" : ""}${money(item.amountKes)}`}</strong></div>`).join("");
}
function renderWalletHistory(ledger, topups = []) {
  const recordedReferences = new Set(ledger.map(item => item.reference));
  const uncreditedTopups = topups
    .filter(topup => !recordedReferences.has(topup.reference) && topup.status !== "PAID")
    .map(topup => ({
      amountKes: 0,
      reference: topup.reference,
      description: `Paystack top-up · ${topup.status}`,
      displayAmount: `${money(topup.amountKes)} · ${topup.status}`,
      status: topup.status,
      createdAt: topup.createdAt
    }));
  return renderLedger([...ledger, ...uncreditedTopups].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)));
}
function renderActivityChart(ledger) {
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date();
    date.setUTCHours(0, 0, 0, 0);
    date.setUTCDate(date.getUTCDate() - (6 - index));
    const key = date.toISOString().slice(0, 10);
    const total = ledger.filter(item => new Date(item.createdAt).toISOString().slice(0, 10) === key)
      .reduce((sum, item) => sum + Number(item.amountKes || 0), 0);
    return { date, key, total };
  });
  const maxAmount = Math.max(1, ...days.map(day => Math.abs(day.total)));
  document.getElementById("activityChart").innerHTML = days.map(day => {
    const height = day.total ? Math.max(5, Math.round(Math.abs(day.total) / maxAmount * 100)) : 3;
    return `<div class="chart-column" title="${escapeHtml(day.key)} · ${money(day.total)}"><small>${day.total ? money(day.total) : "—"}</small><div class="chart-track"><i class="${day.total < 0 ? "negative-bar" : ""}" style="height:${height}%"></i></div><span>${day.date.toLocaleDateString(undefined, { weekday: "short" })}</span></div>`;
  }).join("");
}
function renderPlans(plans) {
  plansGrid.innerHTML = plans.map(plan => `
    <article class="plan">
      <div class="plan-name">${escapeHtml(plan.name)}</div>
      <p class="plan-desc">${escapeHtml(plan.description)}</p>
      <div class="price">${money(plan.priceKes)}<small> / plan</small></div>
      <ul>${plan.features.map(feature => `<li>${escapeHtml(feature)}</li>`).join("")}</ul>
      <button class="btn btn-outline" data-plan="${escapeHtml(plan.id)}">Choose ${escapeHtml(plan.name)} →</button>
    </article>`).join("");
  plansGrid.querySelectorAll("[data-plan]").forEach(button => {
    button.addEventListener("click", () => {
      const plan = plans.find(p => p.id === button.dataset.plan);
      if (currentCustomer) openCheckout(plan);
      else {
        pendingPlan = plan;
        openSignIn();
      }
    });
  });
}
function renderPaymentMethods(methods) {
  paymentMethods = methods;
  paymentMethodsContainer.innerHTML = methods.map((method, index) => `
    <label class="payment-method ${method.enabled ? "" : "unavailable"}">
      <input type="radio" name="paymentMethod" value="${escapeHtml(method.id)}" ${index === 0 ? "checked" : ""} ${method.enabled ? "" : "disabled"}>
      <span><b>${escapeHtml(method.label)}</b><small>${method.enabled ? paymentDescription(method.id) : "Not configured yet"}</small></span>
    </label>`).join("");
  paymentMethodsContainer.querySelectorAll('input[name="paymentMethod"]').forEach(input => {
    input.addEventListener("change", updatePaymentFields);
  });
  const firstEnabled = methods.find(method => method.enabled);
  if (firstEnabled) paymentMethodsContainer.querySelector(`input[value="${firstEnabled.id}"]`).checked = true;
  updatePaymentFields();
}
function paymentDescription(method) {
  return { mpesa: "STK Push to your Kenyan phone", paypal: "PayPal secure checkout", crypto: "Coinbase Commerce checkout" }[method];
}
function updatePaymentFields() {
  const selected = checkoutForm.querySelector('input[name="paymentMethod"]:checked')?.value;
  const isMpesa = selected === "mpesa";
  mpesaPhoneField.hidden = !isMpesa;
  document.getElementById("customerPhone").required = isMpesa;
}
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[char]));
}
function openCheckout(plan) {
  if (!currentCustomer) {
    pendingPlan = plan;
    openSignIn();
    return;
  }
  document.getElementById("packageId").value = plan.id;
  document.getElementById("chosenPlan").textContent = `${plan.name} — ${money(plan.priceKes)}`;
  document.getElementById("checkoutAccountEmail").textContent = `Signed in as ${currentCustomer.email}`;
  checkoutMessage.textContent = "";
  checkoutForm.reset();
  document.getElementById("packageId").value = plan.id;
  const firstEnabled = paymentMethods.find(method => method.enabled);
  if (firstEnabled) paymentMethodsContainer.querySelector(`input[value="${firstEnabled.id}"]`).checked = true;
  updatePaymentFields();
  dialog.showModal();
}
function openSignIn() {
  document.getElementById("requestCodeMessage").textContent = "";
  document.getElementById("verifyCodeMessage").textContent = "";
  requestCodeForm.hidden = false;
  document.getElementById("showPasswordLogin").hidden = false;
  document.getElementById("passwordLoginForm").hidden = true;
  if (!signInDialog.open) signInDialog.showModal();
}
function setCustomer(customer) {
  currentCustomer = customer;
  if (customer) {
    accountStatus.textContent = customer.email;
    authButton.textContent = "Sign out";
    document.getElementById("accountAuthButton").textContent = "Sign out";
    document.getElementById("accountEmail").textContent = customer.email;
    document.getElementById("welcomeName").textContent = "";
    void loadCustomerWorkspace();
  } else {
    accountStatus.textContent = "Not signed in";
    authButton.textContent = "Sign in";
    document.getElementById("accountAuthButton").textContent = "Sign in";
    document.getElementById("accountEmail").textContent = "Sign in to view your account";
    document.getElementById("walletBalance").textContent = money(0);
    document.getElementById("overviewBalance").textContent = money(0);
    walletBalance = 0;
    proxyOrders = [];
    document.getElementById("totalOrders").textContent = "0";
    document.getElementById("activeProxies").textContent = "0";
    document.getElementById("expiredProxies").textContent = "0";
    document.getElementById("proxyOrdersList").innerHTML = '<div class="empty-state">Sign in to load your proxy orders.</div>';
    document.getElementById("walletLedger").innerHTML = '<div class="empty-state">Sign in to view your wallet.</div>';
    document.getElementById("dashboardLedger").innerHTML = '<div class="empty-state">Sign in to view your wallet.</div>';
    document.getElementById("dashboardOrders").innerHTML = '<div class="empty-state">Sign in to view your orders.</div>';
    document.getElementById("recentActivity").innerHTML = '<div class="empty-state">Sign in to see your recent activity.</div>';
    document.getElementById("activityChart").innerHTML = '<div class="empty-state">Sign in to view wallet activity.</div>';
    document.getElementById("ticketList").innerHTML = '<div class="empty-state">Sign in to load your support requests.</div>';
    document.getElementById("notificationsList").innerHTML = '<div class="empty-state">Sign in to load notifications.</div>';
  }
}
function serviceStatus(order) {
  if (order.status === "ACTIVE" && order.expiresAt && new Date(order.expiresAt).getTime() <= Date.now()) return "EXPIRED";
  return order.status;
}
function renderProxyOrders(orders) {
  proxyOrders = orders;
  const active = orders.filter(order => serviceStatus(order) === "ACTIVE").length;
  const expired = orders.filter(order => serviceStatus(order) === "EXPIRED").length;
  document.getElementById("totalOrders").textContent = String(orders.length);
  document.getElementById("activeProxies").textContent = String(active);
  document.getElementById("expiredProxies").textContent = String(expired);
  const html = orders.length ? orders.map(order => {
    const status = serviceStatus(order);
    const canReplace = status === "ACTIVE" && !order.replacementCount && order.deliveredAt &&
      Date.now() <= new Date(order.deliveredAt).getTime() + 15 * 60 * 1000 &&
      order.replacementStatus !== "PENDING";
    const canRenew = ["ACTIVE", "EXPIRED"].includes(status) &&
      (!order.expiresAt || new Date(order.expiresAt).getTime() <= Date.now() + 7 * 24 * 60 * 60 * 1000);
    const credential = order.credentials;
    return `<article class="service-card">
      <div class="service-main"><div class="service-heading"><span class="proxy-icon">${escapeHtml(order.country.slice(0, 2).toUpperCase())}</span><div><h3>${escapeHtml(order.country)} ${escapeHtml(order.proxyType)}</h3><small>${escapeHtml(order.id)} · ${order.durationDays} days</small></div><span class="status-pill status-${status.toLowerCase()}">${escapeHtml(order.replacementStatus === "PENDING" ? "REPLACEMENT PENDING" : status)}</span></div>
      <div class="service-details"><span>Purchased <b>${new Date(order.createdAt).toLocaleDateString()}</b></span><span>Expires <b>${order.expiresAt ? new Date(order.expiresAt).toLocaleString() : "Awaiting assignment"}</b></span><span>Order total <b>${money(order.amountKes)}</b></span></div>
      ${credential ? `<div class="credential-box"><div><small>PROXY ENDPOINT</small><code>${escapeHtml(credential.host)}:${escapeHtml(credential.port)}</code></div><div><small>USERNAME</small><code>${escapeHtml(credential.username)}</code></div><div><small>PASSWORD</small><code>${escapeHtml(credential.password)}</code></div><button class="btn btn-outline small" data-copy-proxy="${escapeHtml(order.id)}">Copy details</button></div>` : `<p class="fulfillment-note">Your proxy is being prepared. Credentials will appear here after assignment.</p>`}
      ${order.replacementStatus === "DECLINED" ? `<p class="request-status">Replacement request reviewed: ${escapeHtml(order.replacementDecisionNote || "not approved")}</p>` : ""}
      ${order.replacementStatus === "PENDING" ? '<p class="request-status">Your replacement request is with the support team.</p>' : ""}
      ${canReplace ? `<button class="btn btn-outline small" data-request-replacement="${escapeHtml(order.id)}">Request replacement</button><small class="replacement-window">Available for 15 minutes after delivery.</small>` : ""}
      ${canRenew ? `<button class="btn btn-outline small" data-renew-order="${escapeHtml(order.id)}">Renew package</button>` : ""}
      ${order.replacementCount ? '<span class="request-status">Replacement already provided for this order.</span>' : ""}
      </div></article>`;
  }).join("") : '<div class="empty-state">No proxy orders yet. Browse the marketplace to choose your first package.</div>';
  document.getElementById("proxyOrdersList").innerHTML = html;
  document.getElementById("dashboardOrders").innerHTML = orders.length
    ? orders.slice(0, 4).map(order => `<div class="compact-order"><span class="proxy-icon">${escapeHtml(order.country.slice(0, 2).toUpperCase())}</span><div><b>${escapeHtml(order.country)} ${escapeHtml(order.proxyType)}</b><small>${escapeHtml(order.id)} · ${escapeHtml(serviceStatus(order))}</small></div><strong>${money(order.amountKes)}</strong></div>`).join("")
    : '<div class="empty-state">Your recent orders will appear here.</div>';
  document.getElementById("recentActivity").innerHTML = orders.length
    ? orders.slice(0, 3).map(order => `<div class="activity-row"><span class="activity-icon credit-icon">◈</span><div class="activity-copy"><b>${escapeHtml(order.country)} ${escapeHtml(order.proxyType)} order</b><small>${new Date(order.createdAt).toLocaleString()} · ${escapeHtml(serviceStatus(order))}</small></div></div>`).join("")
    : '<div class="empty-state">Your activity will appear here after your first order.</div>';
}
async function loadCustomerWorkspace() {
  if (!currentCustomer) return;
  try {
    const [wallet, services] = await Promise.all([
      requestJson("/api/wallet"),
      requestJson("/api/proxy-orders")
    ]);
    walletBalance = wallet.balanceKes;
    document.getElementById("walletBalance").textContent = money(wallet.balanceKes);
    document.getElementById("overviewBalance").textContent = money(wallet.balanceKes);
    document.getElementById("walletLedger").innerHTML = renderWalletHistory(wallet.ledger, wallet.topups);
    document.getElementById("dashboardLedger").innerHTML = renderLedger(wallet.ledger.slice(0, 5));
    renderActivityChart(wallet.ledger);
    renderProxyOrders(services.orders);
  } catch (error) {
    document.getElementById("recentActivity").innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`;
  }
}
async function loadCustomerSession() {
  try {
    const response = await fetch("/api/auth/session");
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not check sign-in status.");
    setCustomer(data.customer);
  } catch (error) {
    accountStatus.textContent = error.message;
  }
}
authButton.addEventListener("click", async () => {
  if (!currentCustomer) {
    openSignIn();
    return;
  }
  authButton.disabled = true;
  try {
    const response = await fetch("/api/auth/logout", { method: "POST" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not sign out.");
    setCustomer(null);
    proxyOrders = [];
    document.getElementById("proxyOrdersList").innerHTML = '<div class="empty-state">Sign in to load your proxy orders.</div>';
    accountStatus.textContent = "You have signed out.";
  } catch (error) {
    accountStatus.textContent = error.message;
  } finally {
    authButton.disabled = false;
  }
});
requestCodeForm.addEventListener("submit", async event => {
  event.preventDefault();
  const email = document.getElementById("signInEmail").value.trim();
  const message = document.getElementById("requestCodeMessage");
  const button = document.getElementById("requestCodeButton");
  button.disabled = true;
  message.textContent = "Sending your verification code…";
  try {
    const response = await fetch("/api/auth/request-code", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email,
        password: document.getElementById("signupPassword").value
      })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not send the sign-in code.");
    document.getElementById("codeSentTo").textContent = `Enter the code sent to ${email}. It expires in 10 minutes.`;
    document.getElementById("verifyCodeMessage").textContent = "";
    verifyCodeForm.hidden = false;
    document.getElementById("showPasswordLogin").hidden = true;
    message.textContent = data.message;
    document.getElementById("signInCode").focus();
  } catch (error) {
    message.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
verifyCodeForm.addEventListener("submit", async event => {
  event.preventDefault();
  const button = document.getElementById("verifyCodeButton");
  const message = document.getElementById("verifyCodeMessage");
  button.disabled = true;
  message.textContent = "Verifying code…";
  try {
    const response = await fetch("/api/auth/verify-code", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: document.getElementById("signInEmail").value.trim(),
        code: document.getElementById("signInCode").value.trim()
      })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not verify the code.");
    setCustomer(data.customer);
    signInDialog.close();
    requestCodeForm.reset();
    verifyCodeForm.reset();
    verifyCodeForm.hidden = true;
    document.getElementById("showPasswordLogin").hidden = false;
    document.getElementById("passwordLoginForm").reset();
    if (pendingPlan) {
      const plan = pendingPlan;
      pendingPlan = null;
      openCheckout(plan);
    }
  } catch (error) {
    message.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
document.getElementById("changeEmailButton").addEventListener("click", () => {
  verifyCodeForm.reset();
  verifyCodeForm.hidden = true;
  document.getElementById("verifyCodeMessage").textContent = "";
  document.getElementById("requestCodeMessage").textContent = "";
});
document.getElementById("showPasswordLogin").addEventListener("click", () => {
  document.getElementById("passwordLoginEmail").value = document.getElementById("signInEmail").value;
  requestCodeForm.hidden = true;
  document.getElementById("passwordLoginForm").hidden = false;
  document.getElementById("passwordLoginMessage").textContent = "";
});
document.getElementById("showEmailLogin").addEventListener("click", () => {
  document.getElementById("signInEmail").value = document.getElementById("passwordLoginEmail").value;
  document.getElementById("passwordLoginForm").hidden = true;
  requestCodeForm.hidden = false;
  document.getElementById("showPasswordLogin").hidden = false;
});
document.getElementById("passwordLoginForm").addEventListener("submit", async event => {
  event.preventDefault();
  const message = document.getElementById("passwordLoginMessage");
  const button = event.target.querySelector('button[type="submit"]');
  button.disabled = true;
  message.textContent = "Signing in…";
  try {
    const data = await requestJson("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: document.getElementById("passwordLoginEmail").value.trim(),
        password: document.getElementById("passwordLoginPassword").value
      })
    });
    setCustomer(data.customer);
    signInDialog.close();
    document.getElementById("passwordLoginForm").reset();
    if (pendingPlan) {
      const plan = pendingPlan;
      pendingPlan = null;
      openCheckout(plan);
    }
  } catch (error) {
    message.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
async function loadPlans() {
  try {
    const response = await fetch("/api/config");
    if (!response.ok) throw new Error("Could not load plans");
    const config = await response.json();
    renderPlans(config.packages);
    renderPaymentMethods(config.paymentMethods);
    proxyProducts = config.proxyProducts || [];
    kesPerUsd = config.kesPerUsd;
    renderCategoryTiles(proxyProducts);
    const countries = [...new Map(proxyProducts.map(product => [product.countryId, product.country])).entries()];
    for (const select of [document.getElementById("countryFilter"), document.getElementById("categoryCountryFilter")]) {
      select.innerHTML = '<option value="">All locations</option>' + countries.map(([id, name]) =>
        `<option value="${escapeHtml(id)}">${escapeHtml(name)}</option>`).join("");
    }
    renderProxyOffers(proxyProducts, document.getElementById("proxyCatalogGrid"));
    document.getElementById("topupButton").disabled = !config.paystackEnabled;
    if (!config.paystackEnabled) document.getElementById("topupMessage").textContent = "Paystack is not configured on the server yet.";
  } catch (error) {
    const message = escapeHtml(error.message);
    plansGrid.innerHTML = `<div class="empty">${message}</div>`;
    document.getElementById("proxyCatalogGrid").innerHTML = `<div class="empty-state">${message}</div>`;
  }
}
checkoutForm.addEventListener("submit", async event => {
  event.preventDefault();
  const method = checkoutForm.querySelector('input[name="paymentMethod"]:checked')?.value;
  if (!method || !paymentMethods.some(item => item.id === method && item.enabled)) {
    checkoutMessage.textContent = "Choose an available payment method.";
    return;
  }
  payButton.disabled = true;
  payButton.textContent = "Creating order…";
  checkoutMessage.textContent = "Please wait while your order is created.";
  try {
    const orderResponse = await fetch("/api/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        packageId: document.getElementById("packageId").value,
        customerName: document.getElementById("customerName").value,
        phone: document.getElementById("customerPhone").value.trim(),
        paymentMethod: method
      })
    });
    const orderData = await orderResponse.json();
    if (!orderResponse.ok) throw new Error(orderData.error || "Could not create order.");
    activeOrderId = orderData.order.id;
    checkoutMessage.textContent = `Order ${activeOrderId} created. Preparing ${method} checkout…`;

    const paymentResponse = await fetch(`/api/orders/${encodeURIComponent(activeOrderId)}/pay/${method}`, { method: "POST" });
    const paymentData = await paymentResponse.json();
    if (!paymentResponse.ok) throw new Error(paymentData.error || `Could not start ${method} checkout.`);

    if (method === "mpesa") {
      checkoutMessage.textContent = `${paymentData.message} Your order reference is ${activeOrderId}.`;
      payButton.textContent = "Payment prompt requested";
      startStatusPolling(activeOrderId);
    } else {
      const redirectUrl = method === "paypal" ? paymentData.approvalUrl : paymentData.hostedUrl;
      if (!redirectUrl) throw new Error("Payment provider did not return a checkout link.");
      window.location.assign(redirectUrl);
    }
  } catch (error) {
    checkoutMessage.textContent = error.message;
    payButton.disabled = false;
    payButton.textContent = "Continue to payment";
  }
});
async function startStatusPolling(orderId) {
  const started = Date.now();
  const timer = setInterval(async () => {
    try {
      const response = await fetch(`/api/orders/${encodeURIComponent(orderId)}`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not refresh payment status.");
      if (data.order.status === "PAID") {
        checkoutMessage.textContent = `Payment confirmed. Receipt: ${data.order.mpesaReceipt || "recorded"}. Order ${orderId} is paid.`;
        clearInterval(timer);
      } else if (["FAILED", "REVIEW_REQUIRED"].includes(data.order.status)) {
        checkoutMessage.textContent = `Order status: ${data.order.status}. ${data.order.failureReason || data.order.callbackNote || ""}`;
        clearInterval(timer);
      }
    } catch (error) {
      checkoutMessage.textContent = `${error.message} We will keep checking for payment confirmation.`;
    }
    if (Date.now() - started > 120000) {
      clearInterval(timer);
      checkoutMessage.textContent = `Payment is still processing for order ${orderId}. Check Order History for the latest status.`;
    }
  }, 4000);
}
document.getElementById("lookupForm").addEventListener("submit", async event => {
  event.preventDefault();
  const id = document.getElementById("lookupId").value.trim();
  const result = document.getElementById("lookupResult");
  if (!currentCustomer) {
    result.textContent = "Sign in with your verified email to view your orders.";
    openSignIn();
    return;
  }
  result.textContent = "Checking order…";
  try {
    const response = await fetch(`/api/orders/${encodeURIComponent(id)}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Order not found.");
    result.textContent = `Order ${data.order.id} · ${data.order.packageName} · ${data.order.status} · ${data.order.createdAt.slice(0,10)}`;
  } catch (error) {
    result.textContent = error.message;
  }
});
document.addEventListener("click", event => {
  const viewButton = event.target.closest("[data-view]");
  if (viewButton) {
    event.preventDefault();
    setView(viewButton.dataset.view);
  }
  const categoryButton = event.target.closest("[data-category]");
  if (categoryButton) {
    const categoryId = categoryButton.dataset.category;
    const categoryProducts = proxyProducts.filter(product => product.categoryId === categoryId);
    if (!categoryProducts.length) return;
    document.getElementById("categoryTitle").textContent = categoryProducts[0].category;
    document.getElementById("categoryTitle").dataset.categoryId = categoryId;
    const locations = [...new Set(categoryProducts.map(product => product.country))];
    document.getElementById("categoryDescription").textContent =
      `${categoryProducts[0].type} packages in ${locations.join(", ")}.`;
    document.getElementById("categoryCountryFilter").value = "";
    document.getElementById("categorySortFilter").value = "recommended";
    renderProxyOffers(proxyProducts, document.getElementById("categoryCatalogGrid"), categoryId);
    setView("category");
  }
  const buyButton = event.target.closest("[data-buy-product]");
  if (buyButton) void purchaseProxy(buyButton.dataset.buyProduct, buyButton);
  const copyButton = event.target.closest("[data-copy-proxy]");
  if (copyButton) {
    const order = proxyOrders.find(item => item.id === copyButton.dataset.copyProxy);
    if (!order?.credentials) return;
    const details = `${order.credentials.host}:${order.credentials.port}:${order.credentials.username}:${order.credentials.password}`;
    navigator.clipboard.writeText(details).then(() => {
      copyButton.textContent = "Copied";
      setTimeout(() => { copyButton.textContent = "Copy details"; }, 1600);
    }).catch(() => {
      document.getElementById("lookupResult").textContent = "Clipboard access was denied by your browser.";
    });
  }
  const replaceButton = event.target.closest("[data-request-replacement]");
  if (replaceButton) {
    document.getElementById("replacementOrderId").value = replaceButton.dataset.requestReplacement;
    document.getElementById("replacementReason").value = "";
    document.getElementById("replacementMessage").textContent = "";
    document.getElementById("replacementDialog").showModal();
  }
  const renewButton = event.target.closest("[data-renew-order]");
  if (renewButton) void renewProxyOrder(renewButton.dataset.renewOrder, renewButton);
});
document.querySelectorAll("#catalogSearch, #countryFilter, #priceFilter, #sortFilter").forEach(element => {
  element.addEventListener("input", () => renderProxyOffers(proxyProducts, document.getElementById("proxyCatalogGrid")));
  element.addEventListener("change", () => renderProxyOffers(proxyProducts, document.getElementById("proxyCatalogGrid")));
});
document.getElementById("categoryCountryFilter").addEventListener("change", () =>
  renderProxyOffers(proxyProducts, document.getElementById("categoryCatalogGrid"), document.getElementById("categoryTitle").dataset.categoryId || ""));
document.getElementById("categorySortFilter").addEventListener("change", () =>
  renderProxyOffers(proxyProducts, document.getElementById("categoryCatalogGrid"), document.getElementById("categoryTitle").dataset.categoryId || ""));

async function renewProxyOrder(orderId, button) {
  if (!currentCustomer) {
    openSignIn();
    return;
  }
  button.disabled = true;
  button.textContent = "Renewing…";
  try {
    const data = await requestJson(`/api/proxy-orders/${encodeURIComponent(orderId)}/renew`, {
      method: "POST",
      headers: { "Idempotency-Key": crypto.randomUUID() }
    });
    document.getElementById("topupMessage").textContent = `Renewal ${data.order.id} is queued for fulfillment.`;
    await loadCustomerWorkspace();
  } catch (error) {
    button.textContent = error.message;
    setTimeout(() => { button.textContent = "Renew package"; }, 2500);
  } finally {
    button.disabled = false;
  }
}

async function purchaseProxy(productId, button) {
  if (!currentCustomer) {
    openSignIn();
    return;
  }
  const product = proxyProducts.find(item => item.id === productId);
  if (!product) return;
  button.disabled = true;
  button.textContent = "Placing order…";
  try {
    const data = await requestJson("/api/proxy-orders", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({ productId })
    });
    document.getElementById("topupMessage").textContent = `Order ${data.order.id} received. Your balance is ${money(data.balanceKes)}.`;
    await loadCustomerWorkspace();
    setView("orders");
  } catch (error) {
    if (error.message.includes("wallet balance is too low")) {
      setView("wallet");
      document.getElementById("topupMessage").textContent = error.message;
      return;
    }
    button.textContent = error.message;
    setTimeout(() => { button.textContent = "Buy with wallet"; }, 2500);
  } finally {
    button.disabled = false;
  }
}

document.getElementById("topupForm").addEventListener("submit", async event => {
  event.preventDefault();
  const button = document.getElementById("topupButton");
  const message = document.getElementById("topupMessage");
  if (!currentCustomer) {
    openSignIn();
    return;
  }
  button.disabled = true;
  message.textContent = "Connecting to Paystack…";
  try {
    const data = await requestJson("/api/wallet/topups", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amountKes: Number(document.getElementById("topupAmount").value) })
    });
    if (!data.authorizationUrl) throw new Error("Paystack did not return a checkout link. Please try again.");
    window.location.assign(data.authorizationUrl);
  } catch (error) {
    message.textContent = error.message;
    button.disabled = false;
  }
});

document.getElementById("replacementForm").addEventListener("submit", async event => {
  event.preventDefault();
  const button = document.getElementById("replacementSubmit");
  const message = document.getElementById("replacementMessage");
  button.disabled = true;
  message.textContent = "Submitting your request…";
  try {
    await requestJson(`/api/proxy-orders/${encodeURIComponent(document.getElementById("replacementOrderId").value)}/replacement`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: document.getElementById("replacementReason").value })
    });
    message.textContent = "Request sent. The support team will review it.";
    await loadCustomerWorkspace();
    setTimeout(() => document.getElementById("replacementDialog").close(), 1100);
  } catch (error) {
    message.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

async function loadTickets() {
  if (!currentCustomer) {
    document.getElementById("ticketList").innerHTML = '<div class="empty-state">Sign in to load your support requests.</div>';
    return;
  }
  try {
    const data = await requestJson("/api/support/tickets");
    document.getElementById("ticketList").innerHTML = data.tickets.length ? data.tickets.map(ticket =>
      `<div class="activity-row"><span class="activity-icon blue-icon">◉</span><div class="activity-copy"><b>${escapeHtml(ticket.subject)}</b><small>${escapeHtml(ticket.id)} · ${new Date(ticket.createdAt).toLocaleString()} · ${escapeHtml(ticket.status)}</small>${ticket.adminReply ? `<small>Support: ${escapeHtml(ticket.adminReply)}</small>` : ""}</div></div>`
    ).join("") : '<div class="empty-state">No support tickets. Contact support if you need help.</div>';
  } catch (error) {
    document.getElementById("ticketList").innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`;
  }
}
document.getElementById("supportForm").addEventListener("submit", async event => {
  event.preventDefault();
  const message = document.getElementById("supportMessage");
  if (!currentCustomer) {
    message.textContent = "Sign in with your verified email to create a support ticket.";
    openSignIn();
    return;
  }
  try {
    const data = await requestJson("/api/support/tickets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        subject: document.getElementById("ticketSubject").value,
        message: document.getElementById("ticketMessage").value
      })
    });
    event.target.reset();
    message.textContent = `Ticket ${data.ticket.id} created.`;
    await loadTickets();
  } catch (error) {
    message.textContent = error.message;
  }
});
async function loadNotifications() {
  if (!currentCustomer) {
    document.getElementById("notificationsList").innerHTML = '<div class="empty-state">Sign in to load notifications.</div>';
    return;
  }
  try {
    const data = await requestJson("/api/notifications");
    document.getElementById("notificationsList").innerHTML = data.notifications.length ? data.notifications.map(item =>
      `<div class="activity-row"><span class="activity-icon blue-icon">♧</span><div class="activity-copy"><b>${escapeHtml(item.title)}</b><small>${escapeHtml(item.detail)} · ${new Date(item.createdAt).toLocaleString()}</small></div></div>`
    ).join("") : '<div class="empty-state">You are all caught up.</div>';
    document.getElementById("notificationDot").hidden = true;
  } catch (error) {
    document.getElementById("notificationsList").innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`;
  }
}

document.getElementById("adminLoginForm").addEventListener("submit", async event => {
  event.preventDefault();
  const key = document.getElementById("adminKey").value.trim();
  if (await loadAdminWorkspace(key)) {
    sessionStorage.setItem("proxyhubAdminKey", key);
    document.getElementById("adminKey").value = "";
  } else {
    sessionStorage.removeItem("proxyhubAdminKey");
  }
});
document.getElementById("refreshAdmin").addEventListener("click", () => void loadAdminWorkspace());
async function loadAdminWorkspace(key = sessionStorage.getItem("proxyhubAdminKey")) {
  if (!key) return false;
  const message = document.getElementById("adminMessage");
  message.textContent = "Loading protected records…";
  try {
    const data = await requestJson("/api/admin/proxy-orders", { headers: { "x-admin-key": key } });
    document.getElementById("adminWorkspace").hidden = false;
    message.textContent = "Admin access verified.";
    document.getElementById("adminOrders").innerHTML = data.orders.length ? data.orders.map(order => `
      <article class="admin-order"><div class="admin-order-heading"><div><b>${escapeHtml(order.country)} ${escapeHtml(order.proxyType)}</b><small>${escapeHtml(order.id)} · ${escapeHtml(order.email)}</small></div><span class="status-pill status-${order.status.toLowerCase()}">${escapeHtml(order.replacementStatus === "PENDING" ? "REPLACEMENT REQUEST" : order.status)}</span></div>
      ${order.replacementStatus === "PENDING" ? `<p class="admin-reason">Customer report: ${escapeHtml(order.replacementReason || "")}</p>` : ""}
      ${order.status === "FULFILLMENT_PENDING" || order.replacementStatus === "PENDING" ? `<form class="fulfill-form" data-fulfill-order="${escapeHtml(order.id)}"><label>Host<input name="host" required maxlength="253"></label><label>Port<input name="port" type="number" min="1" max="65535" required></label><label>Username<input name="username" required maxlength="120"></label><label>Password<input name="password" type="password" required maxlength="200"></label><button class="btn btn-primary" type="submit">${order.replacementStatus === "PENDING" ? "Approve & assign replacement" : "Assign proxy"}</button>${order.replacementStatus === "PENDING" ? `<button class="btn btn-outline" type="button" data-decline-replacement="${escapeHtml(order.id)}">Decline request</button>` : ""}</form>` : `<small>Created ${new Date(order.createdAt).toLocaleString()} · expires ${order.expiresAt ? new Date(order.expiresAt).toLocaleString() : "not assigned"}</small>`}
      ${order.status === "FULFILLMENT_PENDING" && order.replacementStatus !== "PENDING" ? `<button class="btn btn-outline small" type="button" data-refund-order="${escapeHtml(order.id)}">Refund to wallet</button>` : ""}
      </article>`).join("") : '<div class="empty-state">No proxy orders yet.</div>';
    document.getElementById("adminTopups").innerHTML = data.topups.length ? data.topups.map(topup =>
      `<div class="activity-row"><span class="activity-icon blue-icon">◈</span><div class="activity-copy"><b>${escapeHtml(topup.email)} · ${money(topup.amountKes)}</b><small>${escapeHtml(topup.reference)} · ${escapeHtml(topup.status)}</small></div></div>`
    ).join("") : '<div class="empty-state">No top-up history.</div>';
    const metrics = data.metrics || { customers: 0, orders: 0, active: 0, proxy_sales_kes: 0 };
    document.getElementById("adminMetricCards").innerHTML = [
      ["Customers", metrics.customers],
      ["Proxy orders", metrics.orders],
      ["Active services", metrics.active],
      ["Proxy sales", money(metrics.proxy_sales_kes)]
    ].map(([label, value]) => `<article class="stat-card"><div><small>${escapeHtml(label)}</small><strong>${escapeHtml(value)}</strong></div></article>`).join("");
    document.getElementById("adminProducts").innerHTML = data.products.length ? data.products.map(product => `
      <form class="admin-product-row" data-update-product="${escapeHtml(product.id)}">
        <div class="admin-product-title"><b>${escapeHtml(product.category)} · ${escapeHtml(product.country)}</b><small>${escapeHtml(product.id)} · ${escapeHtml(product.type)}</small></div>
        <label>Price (KES)<input name="priceKes" type="number" min="1" value="${escapeHtml(product.priceKes)}" required></label>
        <label>Days<input name="durationDays" type="number" min="1" max="365" value="${escapeHtml(product.durationDays)}" required></label>
        <label class="active-toggle"><input name="active" type="checkbox" ${product.active ? "checked" : ""}> Available</label>
        <button class="btn btn-outline small" type="submit">Save</button>
      </form>`).join("") : '<div class="empty-state">No proxy products found.</div>';
    document.getElementById("adminTickets").innerHTML = data.tickets.length ? data.tickets.map(ticket => `
      <article class="admin-order"><div class="admin-order-heading"><div><b>${escapeHtml(ticket.subject)}</b><small>${escapeHtml(ticket.id)} · ${escapeHtml(ticket.email)} · ${escapeHtml(ticket.status)}</small></div></div><p class="admin-reason">${escapeHtml(ticket.message)}</p>
        ${ticket.status !== "CLOSED" ? `<form class="ticket-close-form" data-close-ticket="${escapeHtml(ticket.id)}"><input name="reply" placeholder="Optional reply to customer" maxlength="2000"><button class="btn btn-outline small" type="submit">Close ticket</button></form>` : ""}
      </article>`).join("") : '<div class="empty-state">No support tickets.</div>';
    document.getElementById("adminCustomers").innerHTML = data.customers.length ? data.customers.map(customer =>
      `<div class="activity-row"><span class="activity-icon blue-icon">◎</span><div class="activity-copy"><b>${escapeHtml(customer.email)}</b><small>Joined ${new Date(customer.created_at || customer.createdAt).toLocaleDateString()}</small></div></div>`
    ).join("") : '<div class="empty-state">No customer accounts yet.</div>';
    document.querySelectorAll("[data-fulfill-order]").forEach(form => form.addEventListener("submit", submitFulfillment));
    document.querySelectorAll("[data-update-product]").forEach(form => form.addEventListener("submit", updateProduct));
    document.querySelectorAll("[data-close-ticket]").forEach(form => form.addEventListener("submit", closeTicket));
    return true;
  } catch (error) {
    message.textContent = error.message;
    document.getElementById("adminWorkspace").hidden = true;
    return false;
  }
}
async function submitFulfillment(event) {
  event.preventDefault();
  const form = event.target;
  const values = Object.fromEntries(new FormData(form));
  const key = sessionStorage.getItem("proxyhubAdminKey");
  try {
    await requestJson(`/api/admin/proxy-orders/${encodeURIComponent(form.dataset.fulfillOrder)}/fulfill`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-admin-key": key },
      body: JSON.stringify(values)
    });
    await loadAdminWorkspace();
  } catch (error) {
    document.getElementById("adminMessage").textContent = error.message;
  }
}

async function updateProduct(event) {
  event.preventDefault();
  const form = event.target;
  const values = Object.fromEntries(new FormData(form));
  values.active = form.elements.active.checked;
  try {
    await requestJson(`/api/admin/products/${encodeURIComponent(form.dataset.updateProduct)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "x-admin-key": sessionStorage.getItem("proxyhubAdminKey") },
      body: JSON.stringify({ ...values, priceKes: Number(values.priceKes), durationDays: Number(values.durationDays) })
    });
    await loadAdminWorkspace();
  } catch (error) {
    document.getElementById("adminMessage").textContent = error.message;
  }
}

async function closeTicket(event) {
  event.preventDefault();
  const form = event.target;
  const values = Object.fromEntries(new FormData(form));
  try {
    await requestJson(`/api/admin/support/tickets/${encodeURIComponent(form.dataset.closeTicket)}/close`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-admin-key": sessionStorage.getItem("proxyhubAdminKey") },
      body: JSON.stringify(values)
    });
    await loadAdminWorkspace();
  } catch (error) {
    document.getElementById("adminMessage").textContent = error.message;
  }
}

document.getElementById("adminProductForm").addEventListener("submit", async event => {
  event.preventDefault();
  const form = event.target;
  const values = Object.fromEntries(new FormData(form));
  values.durationDays = Number(values.durationDays);
  values.priceKes = Number(values.priceKes);
  const message = document.getElementById("adminProductMessage");
  try {
    await requestJson("/api/admin/products", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-admin-key": sessionStorage.getItem("proxyhubAdminKey") },
      body: JSON.stringify(values)
    });
    form.reset();
    message.textContent = "Package added to the catalog.";
    await loadAdminWorkspace();
    await loadPlans();
  } catch (error) {
    message.textContent = error.message;
  }
});
document.getElementById("adminOrders").addEventListener("click", async event => {
  const refundButton = event.target.closest("[data-refund-order]");
  if (refundButton) {
    try {
      await requestJson(`/api/admin/proxy-orders/${encodeURIComponent(refundButton.dataset.refundOrder)}/refund`, {
        method: "POST",
        headers: { "x-admin-key": sessionStorage.getItem("proxyhubAdminKey") }
      });
      await loadAdminWorkspace();
    } catch (error) {
      document.getElementById("adminMessage").textContent = error.message;
    }
    return;
  }
  const button = event.target.closest("[data-decline-replacement]");
  if (!button) return;
  try {
    await requestJson(`/api/admin/proxy-orders/${encodeURIComponent(button.dataset.declineReplacement)}/decline-replacement`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-admin-key": sessionStorage.getItem("proxyhubAdminKey") },
      body: JSON.stringify({})
    });
    await loadAdminWorkspace();
  } catch (error) {
    document.getElementById("adminMessage").textContent = error.message;
  }
});
document.getElementById("mobileMenuButton").addEventListener("click", () => document.getElementById("sidebar").classList.toggle("mobile-open"));
document.getElementById("globalSearch").addEventListener("input", event => {
  if (event.target.value) {
    setView("store");
    document.getElementById("catalogSearch").value = event.target.value;
    renderProxyOffers(proxyProducts, document.getElementById("proxyCatalogGrid"));
  }
});
document.getElementById("accountAuthButton").addEventListener("click", () => authButton.click());
document.getElementById("sidebarSignOut").addEventListener("click", () => authButton.click());
async function handleProviderReturn() {
  const query = new URLSearchParams(window.location.search);
  const paystackReference = query.get("reference");
  if (query.get("paystack") === "return" && paystackReference) {
    setView("wallet");
    document.getElementById("topupMessage").textContent = "Verifying your Paystack payment…";
    try {
      const data = await requestJson(`/api/wallet/topups/${encodeURIComponent(paystackReference)}/verify`);
      document.getElementById("topupMessage").textContent = data.status === "PAID"
        ? `Payment confirmed. Your balance is ${money(data.balanceKes)}.`
        : `Payment status: ${data.status}. Your balance changes only after confirmation.`;
      await loadCustomerWorkspace();
    } catch (error) {
      document.getElementById("topupMessage").textContent = error.message;
    }
    window.history.replaceState({}, "", window.location.pathname);
    return;
  }
  const orderId = query.get("order");
  if (!orderId) return;
  const result = document.getElementById("lookupResult");
  if (query.get("paypal") === "return") {
    result.textContent = `Confirming PayPal payment for order ${orderId}…`;
    try {
      const response = await fetch(`/api/orders/${encodeURIComponent(orderId)}/pay/paypal/capture`, { method: "POST" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "PayPal payment could not be confirmed.");
      result.textContent = `Order ${orderId} · ${data.order.status}.`;
    } catch (error) {
      result.textContent = error.message;
    }
  } else if (query.get("crypto") === "return") {
    result.textContent = `Crypto checkout returned for order ${orderId}. Payment status updates after Coinbase confirms the transaction.`;
  } else if (query.has("paypal") || query.has("crypto")) {
    result.textContent = `Checkout cancelled for order ${orderId}.`;
  } else {
    return;
  }
  window.history.replaceState({}, "", window.location.pathname);
}
handleProviderReturn();
loadCustomerSession();
loadPlans();
