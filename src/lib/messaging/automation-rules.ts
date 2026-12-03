// Pure helpers for Messagerie automation rules: matching an incoming e-mail
// against the user's rules and rendering the automatic reply. No I/O here so
// the whole decision logic is unit-testable.

export const AUTOMATION_CONDITION_FIELDS = [
  "from",
  "to",
  "subject",
  "body",
  "any",
] as const;
export type AutomationConditionField =
  (typeof AUTOMATION_CONDITION_FIELDS)[number];

export const AUTOMATION_CONDITION_OPERATORS = [
  "contains",
  "not_contains",
  "equals",
  "starts_with",
  "ends_with",
] as const;
export type AutomationConditionOperator =
  (typeof AUTOMATION_CONDITION_OPERATORS)[number];

export const AUTOMATION_MATCH_MODES = ["all", "any"] as const;
export type AutomationMatchMode = (typeof AUTOMATION_MATCH_MODES)[number];

export const AUTOMATION_FIELD_LABELS: Record<AutomationConditionField, string> = {
  from: "Expéditeur",
  to: "Destinataire",
  subject: "Objet",
  body: "Contenu",
  any: "Objet ou contenu",
};

export const AUTOMATION_OPERATOR_LABELS: Record<
  AutomationConditionOperator,
  string
> = {
  contains: "contient",
  not_contains: "ne contient pas",
  equals: "est égal à",
  starts_with: "commence par",
  ends_with: "se termine par",
};

export const AUTOMATION_MAX_CONDITIONS = 10;
export const AUTOMATION_MAX_FORWARD_RECIPIENTS = 10;
export const AUTOMATION_MAX_RULES = 50;
export const AUTOMATION_DEFAULT_COOLDOWN_HOURS = 24;
export const AUTOMATION_MAX_COOLDOWN_HOURS = 24 * 30;
export const AUTOMATION_DEFAULT_REPLY_SUBJECT = "Re: {{subject}}";

export type AutomationCondition = {
  field: AutomationConditionField;
  operator: AutomationConditionOperator;
  value: string;
};

export type AutomationReplyFormat = "PLAINTEXT" | "HTML";

export type AutomationRule = {
  id: string;
  name: string;
  enabled: boolean;
  position: number;
  matchMode: AutomationMatchMode;
  conditions: AutomationCondition[];
  replyEnabled: boolean;
  replySavedResponseId: string | null;
  replySubject: string;
  replyBody: string;
  replyFormat: AutomationReplyFormat;
  replyCooldownHours: number;
  forwardEnabled: boolean;
  forwardRecipients: string[];
  stopProcessing: boolean;
  createdAt: string;
  updatedAt: string;
};

export type AutomationMessageFacts = {
  fromAddress: string | null;
  fromName: string | null;
  to: string[];
  subject: string;
  bodyText: string;
};

export type AutomationPlan = {
  matchedRuleIds: string[];
  replyRule: AutomationRule | null;
  forwards: Array<{ rule: AutomationRule; recipients: string[] }>;
};

function normalizeForMatch(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function fieldValues(
  field: AutomationConditionField,
  facts: AutomationMessageFacts,
): string[] {
  switch (field) {
    case "from":
      return [
        facts.fromAddress ?? "",
        facts.fromName ?? "",
        [facts.fromName, facts.fromAddress ? `<${facts.fromAddress}>` : ""]
          .filter(Boolean)
          .join(" "),
      ];
    case "to":
      return facts.to.length ? facts.to : [""];
    case "subject":
      return [facts.subject];
    case "body":
      return [facts.bodyText];
    case "any":
      return [facts.subject, facts.bodyText];
  }
}

function matchesValue(
  operator: AutomationConditionOperator,
  candidate: string,
  expected: string,
): boolean {
  switch (operator) {
    case "contains":
    case "not_contains":
      return candidate.includes(expected);
    case "equals":
      return candidate === expected;
    case "starts_with":
      return candidate.startsWith(expected);
    case "ends_with":
      return candidate.endsWith(expected);
  }
}

export function evaluateAutomationCondition(
  condition: AutomationCondition,
  facts: AutomationMessageFacts,
): boolean {
  const expected = normalizeForMatch(condition.value);
  if (!expected.length) {
    // An empty value never restricts anything.
    return true;
  }
  const candidates = fieldValues(condition.field, facts).map(normalizeForMatch);
  const anyMatch = candidates.some((candidate) =>
    matchesValue(condition.operator, candidate, expected),
  );
  return condition.operator === "not_contains" ? !anyMatch : anyMatch;
}

export function automationRuleMatches(
  rule: Pick<AutomationRule, "matchMode" | "conditions">,
  facts: AutomationMessageFacts,
): boolean {
  const conditions = rule.conditions.filter(
    (condition) => normalizeForMatch(condition.value).length > 0,
  );
  if (!conditions.length) {
    return true;
  }
  return rule.matchMode === "any"
    ? conditions.some((condition) => evaluateAutomationCondition(condition, facts))
    : conditions.every((condition) => evaluateAutomationCondition(condition, facts));
}

export function hasAutomationAction(
  rule: Pick<AutomationRule, "replyEnabled" | "forwardEnabled" | "forwardRecipients">,
): boolean {
  return (
    rule.replyEnabled ||
    (rule.forwardEnabled && rule.forwardRecipients.length > 0)
  );
}

// Rules run in position order. The first matching rule with a reply wins (one
// automatic answer per e-mail at most); forwards from every matching rule are
// combined, each recipient once. A matching rule with "stop" ends the chain.
export function planAutomationActions(
  rules: AutomationRule[],
  facts: AutomationMessageFacts,
): AutomationPlan {
  const ordered = [...rules]
    .filter((rule) => rule.enabled && hasAutomationAction(rule))
    .sort((left, right) =>
      left.position !== right.position
        ? left.position - right.position
        : left.createdAt.localeCompare(right.createdAt),
    );

  const plan: AutomationPlan = { matchedRuleIds: [], replyRule: null, forwards: [] };
  const plannedRecipients = new Set<string>();

  for (const rule of ordered) {
    if (!automationRuleMatches(rule, facts)) {
      continue;
    }
    plan.matchedRuleIds.push(rule.id);
    if (rule.replyEnabled && !plan.replyRule) {
      plan.replyRule = rule;
    }
    if (rule.forwardEnabled) {
      const recipients = rule.forwardRecipients
        .map((entry) => entry.trim().toLowerCase())
        .filter((entry) => entry.length > 0 && !plannedRecipients.has(entry));
      recipients.forEach((entry) => plannedRecipients.add(entry));
      if (recipients.length) {
        plan.forwards.push({ rule, recipients });
      }
    }
    if (rule.stopProcessing) {
      break;
    }
  }

  return plan;
}

const TEMPLATE_PLACEHOLDER_REGEX = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;

export const AUTOMATION_TEMPLATE_PLACEHOLDERS = [
  "{{sender_name}}",
  "{{sender_email}}",
  "{{subject}}",
  "{{received_date}}",
  "{{company_name}}",
  "{{company_email}}",
  "{{company_phone}}",
  "{{company_address}}",
] as const;

// Known placeholders are filled; unknown ones (for example {{invoice_number}}
// in a saved response written for documents) are removed so the customer
// never receives raw template markers.
export function renderAutomationTemplate(
  template: string,
  values: Record<string, string | null | undefined>,
): string {
  if (!template) {
    return "";
  }
  return template.replace(TEMPLATE_PLACEHOLDER_REGEX, (_match, name: string) => {
    const value = values[name.trim()];
    return typeof value === "string" ? value : "";
  });
}

export function buildAutomationTemplateValues(input: {
  facts: AutomationMessageFacts;
  receivedAt: Date | null;
  company?: {
    name?: string | null;
    email?: string | null;
    phone?: string | null;
    address?: string | null;
  } | null;
}): Record<string, string> {
  const senderName =
    input.facts.fromName?.trim() ||
    input.facts.fromAddress?.split("@")[0]?.trim() ||
    "";
  const receivedDate = input.receivedAt
    ? new Intl.DateTimeFormat("fr-FR", {
        day: "2-digit",
        month: "long",
        year: "numeric",
        timeZone: "Africa/Tunis",
      }).format(input.receivedAt)
    : "";
  return {
    sender_name: senderName,
    sender_email: input.facts.fromAddress ?? "",
    subject: input.facts.subject,
    received_date: receivedDate,
    client_name: senderName,
    customer_name: senderName,
    company_name: input.company?.name?.trim() ?? "",
    company_email: input.company?.email?.trim() ?? "",
    company_phone: input.company?.phone?.trim() ?? "",
    company_address: input.company?.address?.trim() ?? "",
  };
}

export function buildAutomationReplySubject(
  template: string,
  values: Record<string, string>,
): string {
  const rendered = renderAutomationTemplate(
    template.trim() || AUTOMATION_DEFAULT_REPLY_SUBJECT,
    values,
  )
    .replace(/\s+/g, " ")
    .trim();
  return rendered.length ? rendered.slice(0, 250) : "Re:";
}

export function sanitizeAutomationConditions(value: unknown): AutomationCondition[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const result: AutomationCondition[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const field = record.field;
    const operator = record.operator;
    const rawValue = typeof record.value === "string" ? record.value.trim() : "";
    if (
      typeof field !== "string" ||
      !(AUTOMATION_CONDITION_FIELDS as readonly string[]).includes(field) ||
      typeof operator !== "string" ||
      !(AUTOMATION_CONDITION_OPERATORS as readonly string[]).includes(operator) ||
      !rawValue.length
    ) {
      continue;
    }
    result.push({
      field: field as AutomationConditionField,
      operator: operator as AutomationConditionOperator,
      value: rawValue.slice(0, 200),
    });
    if (result.length >= AUTOMATION_MAX_CONDITIONS) break;
  }
  return result;
}

export function describeAutomationRule(
  rule: Pick<AutomationRule, "matchMode" | "conditions">,
): string {
  if (!rule.conditions.length) {
    return "Tous les nouveaux e-mails";
  }
  const parts = rule.conditions.map(
    (condition) =>
      `${AUTOMATION_FIELD_LABELS[condition.field]} ${AUTOMATION_OPERATOR_LABELS[condition.operator]} « ${condition.value} »`,
  );
  return parts.join(rule.matchMode === "any" ? " ou " : " et ");
}
