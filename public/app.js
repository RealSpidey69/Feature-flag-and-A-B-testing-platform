const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
let token = "";
let flags = [];

async function request(path, method = "GET", data) {
  const response = await fetch(path, {
    method,
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + token,
    },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Request failed");
  return result;
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function renderFlags() {
  const list = $("#flag-list");
  list.replaceChildren();
  if (!flags.length) list.append(element("p", "No flags yet."));
  for (const flag of flags) {
    const row = element("div", undefined, "item");
    const info = element("div");
    info.append(element("strong", flag.key));
    const detail = element("p");
    detail.append(
      element(
        "span",
        flag.enabled ? "Enabled" : "Disabled",
        flag.enabled ? "on" : "",
      ),
    );
    detail.append(
      " · " +
        flag.rollout +
        "% default · " +
        flag.rules.length +
        " segment rules",
    );
    info.append(detail);
    const edit = element("button", "Edit");
    edit.onclick = () => openFlag(flag);
    row.append(info, edit);
    list.append(row);
  }
}

function renderResults(results) {
  const list = $("#results");
  list.replaceChildren();
  if (!results.length) list.append(element("p", "No experiments yet."));
  for (const result of results) {
    const card = element("article", undefined, "card result");
    card.append(
      element("h2", result.key),
      element("p", result.treatmentPercent + "% treatment allocation"),
    );
    const table = element("table");
    const headings = table.createTHead().insertRow();
    for (const title of [
      "Variant",
      "Exposed users",
      "Converted users",
      "Conversion rate",
    ]) {
      const th = element("th", title);
      th.scope = "col";
      headings.append(th);
    }
    const body = table.createTBody();
    for (const arm of ["control", "treatment"]) {
      const { exposed, converted } = result[arm];
      const row = body.insertRow();
      for (const value of [
        arm,
        exposed,
        converted,
        exposed ? ((100 * converted) / exposed).toFixed(1) + "%" : "—",
      ]) {
        row.insertCell().textContent = value;
      }
    }
    card.append(
      table,
      element(
        "p",
        result.pValue === null
          ? "Insufficient data for the significance test."
          : (result.significant
              ? "Significant at 5%"
              : "No significant difference at 5%") +
              " · two-sided p = " +
              result.pValue.toPrecision(3),
      ),
    );
    list.append(card);
  }
}

async function refreshFlags() {
  flags = (await request("/v1/config")).flags;
  renderFlags();
}
async function refreshResults() {
  renderResults(await request("/admin/results"));
}
function status(message) {
  $("#status").textContent = message;
}

$("#auth").onsubmit = async (event) => {
  event.preventDefault();
  token = event.target.elements.token.value;
  try {
    await refreshResults();
    await refreshFlags();
    event.target.reset();
    $("#auth").hidden = true;
    $("#app").hidden = false;
    status("");
  } catch (error) {
    status(error.message);
  }
};
$("#logout").onclick = () => location.reload();

for (const button of $$("[data-tab]")) {
  button.onclick = () => {
    for (const tab of $$("[data-tab]")) {
      const selected = tab === button;
      tab.setAttribute("aria-pressed", String(selected));
      $("#" + tab.dataset.tab).hidden = !selected;
    }
    status("");
    if (button.dataset.tab === "experiments")
      refreshResults().catch((error) => status(error.message));
  };
}

function addCondition(container, condition = { attribute: "", values: [] }) {
  const row = $("#condition-template").content.firstElementChild.cloneNode(
    true,
  );
  row.querySelector(".attribute").value = condition.attribute;
  row.querySelector(".values").value = condition.values.join(", ");
  row.querySelector("button").onclick = () => {
    if (container.children.length > 1) row.remove();
  };
  container.append(row);
}

function addRule(rule = { rollout: 100, conditions: [undefined] }) {
  const row = $("#rule-template").content.firstElementChild.cloneNode(true);
  row.querySelector(".rollout").value = rule.rollout;
  const container = row.querySelector(".conditions");
  for (const condition of rule.conditions) addCondition(container, condition);
  row.querySelector(".add-condition").onclick = () => addCondition(container);
  row.querySelector(".remove-rule").onclick = () => row.remove();
  $("#rules").append(row);
}

function openFlag(flag) {
  const form = $("#flag-form");
  form.elements.key.value = flag?.key ?? "";
  form.elements.key.readOnly = Boolean(flag);
  form.elements.enabled.checked = flag?.enabled ?? true;
  form.elements.rollout.value = flag?.rollout ?? 0;
  $("#rules").replaceChildren();
  for (const rule of flag?.rules ?? []) addRule(rule);
  form.querySelector("[role=alert]").textContent = "";
  $("#flag-dialog").showModal();
}

function submit(form, handler) {
  form.onsubmit = async (event) => {
    event.preventDefault();
    const errorBox = form.querySelector("[role=alert]");
    const button = event.submitter;
    button.disabled = true;
    errorBox.textContent = "";
    try {
      await handler(form);
      form.closest("dialog").close();
    } catch (error) {
      errorBox.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };
}

submit($("#flag-form"), async (form) => {
  const { key, enabled, rollout } = form.elements;
  const rules = $$("#rules fieldset").map((row) => ({
    rollout: row.querySelector(".rollout").valueAsNumber,
    conditions: [...row.querySelectorAll(".condition")].map((condition) => ({
      attribute: condition.querySelector(".attribute").value.trim(),
      values: condition
        .querySelector(".values")
        .value.split(",")
        .map((value) => value.trim())
        .filter(Boolean),
    })),
  }));
  if (!key.readOnly && flags.some((flag) => flag.key === key.value))
    throw new Error("A flag already uses this key. Edit it from the list.");
  await request("/admin/flags/" + encodeURIComponent(key.value), "PUT", {
    key: key.value,
    enabled: enabled.checked,
    rollout: rollout.valueAsNumber,
    rules,
  });
  await refreshFlags();
  status("Flag saved.");
});
submit($("#experiment-form"), async (form) => {
  await request("/admin/experiments", "POST", {
    key: form.elements.key.value,
    treatmentPercent: form.elements.allocation.valueAsNumber,
  });
  await refreshResults();
  status("Experiment created.");
});

$("#new-flag").onclick = () => openFlag();
$("#add-rule").onclick = () => addRule();
$("#new-experiment").onclick = () => {
  $("#experiment-form").reset();
  $("#experiment-form [role=alert]").textContent = "";
  $("#experiment-dialog").showModal();
};
$("#refresh").onclick = () =>
  refreshResults().then(
    () => status("Results refreshed."),
    (error) => status(error.message),
  );
for (const button of $$("[data-cancel]"))
  button.onclick = () => button.closest("dialog").close();
