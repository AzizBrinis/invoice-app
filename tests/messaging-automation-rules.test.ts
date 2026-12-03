import { describe, expect, it } from "vitest";
import {
  automationRuleMatches,
  buildAutomationReplySubject,
  buildAutomationTemplateValues,
  describeAutomationRule,
  planAutomationActions,
  renderAutomationTemplate,
  sanitizeAutomationConditions,
  type AutomationMessageFacts,
  type AutomationRule,
} from "@/lib/messaging/automation-rules";

const facts: AutomationMessageFacts = {
  fromAddress: "sami@client.tn",
  fromName: "Sami Ben Ali",
  to: ["contact@techno-smart.net", "Techno Smart"],
  subject: "Demande de DEVIS pour 10 licences",
  bodyText: "Bonjour,\nPouvez-vous m'envoyer   un devis ?\nMerci",
};

function rule(overrides: Partial<AutomationRule> = {}): AutomationRule {
  return {
    id: overrides.id ?? "rule-1",
    name: "Règle",
    enabled: true,
    position: 0,
    matchMode: "all",
    conditions: [],
    replyEnabled: false,
    replySavedResponseId: null,
    replySubject: "Re: {{subject}}",
    replyBody: "Merci",
    replyFormat: "PLAINTEXT",
    replyCooldownHours: 24,
    forwardEnabled: false,
    forwardRecipients: [],
    stopProcessing: false,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("automation rule matching", () => {
  it("matches case- and whitespace-insensitively", () => {
    expect(
      automationRuleMatches(
        rule({
          conditions: [
            { field: "subject", operator: "contains", value: "devis" },
            { field: "body", operator: "contains", value: "envoyer un DEVIS" },
          ],
        }),
        facts,
      ),
    ).toBe(true);
  });

  it("matches the sender by domain, address or display name", () => {
    const by = (value: string, operator: "ends_with" | "contains" | "equals") =>
      automationRuleMatches(
        rule({ conditions: [{ field: "from", operator, value }] }),
        facts,
      );
    expect(by("@client.tn", "ends_with")).toBe(true);
    expect(by("sami@client.tn", "equals")).toBe(true);
    expect(by("ben ali", "contains")).toBe(true);
    expect(by("@other.tn", "ends_with")).toBe(false);
  });

  it("combines conditions with all / any", () => {
    const conditions = [
      { field: "subject" as const, operator: "contains" as const, value: "facture" },
      { field: "subject" as const, operator: "contains" as const, value: "devis" },
    ];
    expect(automationRuleMatches(rule({ conditions, matchMode: "all" }), facts)).toBe(false);
    expect(automationRuleMatches(rule({ conditions, matchMode: "any" }), facts)).toBe(true);
  });

  it("supports exclusions", () => {
    expect(
      automationRuleMatches(
        rule({ conditions: [{ field: "any", operator: "not_contains", value: "désabonner" }] }),
        facts,
      ),
    ).toBe(true);
    expect(
      automationRuleMatches(
        rule({ conditions: [{ field: "any", operator: "not_contains", value: "licences" }] }),
        facts,
      ),
    ).toBe(false);
  });

  it("applies a rule without conditions to every e-mail", () => {
    expect(automationRuleMatches(rule({ conditions: [] }), facts)).toBe(true);
    expect(describeAutomationRule(rule())).toBe("Tous les nouveaux e-mails");
  });
});

describe("automation planning", () => {
  it("keeps the first reply, combines forwards once each, and honours stop", () => {
    const plan = planAutomationActions(
      [
        rule({ id: "c", position: 2, replyEnabled: true }),
        rule({
          id: "a",
          position: 0,
          replyEnabled: true,
          forwardEnabled: true,
          forwardRecipients: ["Compta@Exemple.com"],
        }),
        rule({
          id: "b",
          position: 1,
          forwardEnabled: true,
          forwardRecipients: ["compta@exemple.com", "boss@exemple.com"],
          stopProcessing: true,
        }),
      ],
      facts,
    );
    expect(plan.replyRule?.id).toBe("a");
    expect(plan.matchedRuleIds).toEqual(["a", "b"]);
    expect(plan.forwards.map((entry) => [entry.rule.id, entry.recipients])).toEqual([
      ["a", ["compta@exemple.com"]],
      ["b", ["boss@exemple.com"]],
    ]);
  });

  it("ignores disabled rules and rules without any action", () => {
    const plan = planAutomationActions(
      [rule({ id: "off", enabled: false, replyEnabled: true }), rule({ id: "noop" })],
      facts,
    );
    expect(plan.replyRule).toBeNull();
    expect(plan.matchedRuleIds).toEqual([]);
  });
});

describe("automation templates", () => {
  const values = buildAutomationTemplateValues({
    facts,
    receivedAt: new Date("2026-12-03T09:00:00Z"),
    company: { name: "Techno Smart", phone: "+216 70 000 000" },
  });

  it("fills known placeholders and removes unknown ones", () => {
    expect(
      renderAutomationTemplate(
        "Bonjour {{ sender_name }}, merci ({{client_name}}). Devis {{quote_number}} — {{company_name}} {{company_phone}}",
        values,
      ),
    ).toBe("Bonjour Sami Ben Ali, merci (Sami Ben Ali). Devis  — Techno Smart +216 70 000 000");
  });

  it("builds a reply subject from the original one", () => {
    expect(buildAutomationReplySubject("Re: {{subject}}", values)).toBe(
      "Re: Demande de DEVIS pour 10 licences",
    );
    expect(buildAutomationReplySubject("", values)).toBe(
      "Re: Demande de DEVIS pour 10 licences",
    );
  });

  it("falls back to the address when the sender has no name", () => {
    const anonymous = buildAutomationTemplateValues({
      facts: { ...facts, fromName: null },
      receivedAt: null,
    });
    expect(anonymous.sender_name).toBe("sami");
  });
});

describe("condition sanitizing", () => {
  it("drops unknown fields, operators and empty values", () => {
    expect(
      sanitizeAutomationConditions([
        { field: "subject", operator: "contains", value: "  devis " },
        { field: "header", operator: "contains", value: "x" },
        { field: "subject", operator: "regex", value: "x" },
        { field: "body", operator: "contains", value: "   " },
        "garbage",
      ]),
    ).toEqual([{ field: "subject", operator: "contains", value: "devis" }]);
  });
});
