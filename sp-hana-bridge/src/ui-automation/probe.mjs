import { SELECTORS, SELECTOR_GROUPS } from "./selectors.mjs";
import { UI_AUTOMATION_ERRORS } from "../../../sp-tasks/lib/ui-automation-contract.js";

function resolve(doc, entry) {
  for (const selector of [entry.selector, ...(entry.fallbacks ?? [])]) {
    const element = doc?.querySelector?.(selector);
    if (element) return { found: true, usedSelector: selector };
  }
  return { found: false, usedSelector: null };
}

export function probeDocument(doc, appVersion, language) {
  const selectors = Object.entries(SELECTORS).map(([id, entry]) => {
    const result = resolve(doc, entry);
    return {
      id,
      selector: entry.selector,
      fallbacks: [...(entry.fallbacks ?? [])],
      required: entry.required === true,
      testedVersions: [...entry.testedVersions],
      group: entry.group,
      found: result.found,
      usedSelector: result.usedSelector,
    };
  });
  const missing = selectors.filter((item) => !item.found).map((item) => item.id);
  const missingGroups = Object.entries(SELECTOR_GROUPS)
    .filter(([, ids]) => ids.some((id) => selectors.find((item) => item.id === id)?.required && !selectors.find((item) => item.id === id)?.found))
    .map(([group]) => group);
  const supported = typeof appVersion === "string" && selectors.some((item) => item.testedVersions.includes(appVersion));
  return {
    appVersion: typeof appVersion === "string" ? appVersion : null,
    language: typeof language === "string" ? language : null,
    supported,
    selectors,
    missing,
    missingGroups,
  };
}

export function checkRequiredSelectors(report, groups = ["core"]) {
  if (!report || report.supported !== true) {
    throw Object.assign(new Error(`SP version is not tested: ${report?.appVersion ?? "unknown"}.`), {
      code: UI_AUTOMATION_ERRORS.unsupported, selectorId: "version", appVersion: report?.appVersion ?? null,
    });
  }
  const missing = (report.selectors ?? []).filter((item) => item.required && groups.includes(item.group) && !item.found);
  if (missing.length) {
    throw Object.assign(new Error(`SP page structure is missing: ${missing.map((item) => item.id).join(", ")}.`), {
      code: UI_AUTOMATION_ERRORS.unsupported, selectorId: missing[0].id, appVersion: report.appVersion,
    });
  }
}
