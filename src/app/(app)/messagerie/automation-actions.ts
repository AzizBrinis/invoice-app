"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAppSectionAccess } from "@/lib/authorization";
import { getMessagingSettingsSummary, resetInboxAutomationCursor } from "@/server/messaging";
import {
  createAutomationRule,
  deleteAutomationRule,
  hasActiveReplyAutomation,
  moveAutomationRule,
  normalizeAutomationRuleInput,
  setAutomationRuleEnabled,
  updateAutomationRule,
} from "@/server/messaging-automations";
import {
  AUTOMATION_CONDITION_FIELDS,
  AUTOMATION_CONDITION_OPERATORS,
  AUTOMATION_MAX_CONDITIONS,
  AUTOMATION_MAX_COOLDOWN_HOURS,
  type AutomationRule,
} from "@/lib/messaging/automation-rules";
import type { ActionResult } from "@/app/(app)/messagerie/actions";

const AUTOMATIONS_PATH = "/messagerie/automatisations";

const ruleSchema = z.object({
  id: z.string().trim().min(1).optional(),
  name: z.string().max(200),
  enabled: z.boolean(),
  matchMode: z.enum(["all", "any"]),
  conditions: z
    .array(
      z.object({
        field: z.enum(AUTOMATION_CONDITION_FIELDS),
        operator: z.enum(AUTOMATION_CONDITION_OPERATORS),
        value: z.string().max(200, "Valeur de condition trop longue."),
      }),
    )
    .max(AUTOMATION_MAX_CONDITIONS, `${AUTOMATION_MAX_CONDITIONS} conditions maximum.`),
  replyEnabled: z.boolean(),
  replySavedResponseId: z.string().trim().nullable(),
  replySubject: z.string().max(300, "Objet trop long."),
  replyBody: z.string().max(50_000, "Message trop long."),
  replyFormat: z.enum(["PLAINTEXT", "HTML"]),
  replyCooldownHours: z.number().int().min(0).max(AUTOMATION_MAX_COOLDOWN_HOURS),
  forwardEnabled: z.boolean(),
  forwardRecipients: z.array(z.string().max(254)).max(50),
  stopProcessing: z.boolean(),
});

export type AutomationRuleFormInput = z.infer<typeof ruleSchema>;

async function requireAutomationUser() {
  const user = await requireAppSectionAccess("messaging");
  return {
    tenantId: user.activeTenantId ?? user.tenantId ?? user.id,
    userId: user.id,
  };
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof z.ZodError) {
    return error.issues[0]?.message ?? "Champs invalides.";
  }
  return error instanceof Error ? error.message : fallback;
}

// When the first reply automation goes live after a quiet period, start from
// the current inbox: mail received while nothing was on gets no answer.
async function restartCursorIfNewlyActive(tenantId: string, wasActive: boolean) {
  if (wasActive) return;
  try {
    await resetInboxAutomationCursor(tenantId);
  } catch (error) {
    console.warn("[messaging-automation] curseur non réinitialisé", error);
  }
}

export async function saveAutomationRuleAction(
  input: AutomationRuleFormInput,
): Promise<ActionResult<AutomationRule>> {
  try {
    const { tenantId, userId } = await requireAutomationUser();
    const parsed = ruleSchema.parse(input);
    const normalized = await normalizeAutomationRuleInput(parsed, {
      savedResponseOwnerIds: Array.from(new Set([userId, tenantId])),
    });

    if (normalized.enabled) {
      const summary = await getMessagingSettingsSummary(tenantId);
      if (!summary.imapConfigured || !summary.smtpConfigured) {
        return {
          success: false,
          message:
            "Configurez IMAP et SMTP (Paramètres de la messagerie) avant d'activer une automatisation.",
        };
      }
    }

    const wasActive = await hasActiveReplyAutomation(tenantId).catch(() => true);
    const rule = parsed.id
      ? await updateAutomationRule(tenantId, parsed.id, normalized)
      : await createAutomationRule(tenantId, normalized);
    if (rule.enabled) {
      await restartCursorIfNewlyActive(tenantId, wasActive);
    }

    revalidatePath(AUTOMATIONS_PATH);
    return {
      success: true,
      message: parsed.id ? "Automatisation mise à jour." : "Automatisation créée.",
      data: rule,
    };
  } catch (error) {
    return {
      success: false,
      message: errorMessage(error, "Impossible d'enregistrer l'automatisation."),
    };
  }
}

export async function toggleAutomationRuleAction(
  id: string,
  enabled: boolean,
): Promise<ActionResult> {
  try {
    const { tenantId } = await requireAutomationUser();
    const wasActive = enabled
      ? await hasActiveReplyAutomation(tenantId).catch(() => true)
      : true;
    await setAutomationRuleEnabled(tenantId, z.string().min(1).parse(id), enabled);
    if (enabled) {
      await restartCursorIfNewlyActive(tenantId, wasActive);
    }
    revalidatePath(AUTOMATIONS_PATH);
    return {
      success: true,
      message: enabled ? "Automatisation activée." : "Automatisation désactivée.",
    };
  } catch (error) {
    return {
      success: false,
      message: errorMessage(error, "Impossible de modifier l'automatisation."),
    };
  }
}

export async function deleteAutomationRuleAction(id: string): Promise<ActionResult> {
  try {
    const { tenantId } = await requireAutomationUser();
    await deleteAutomationRule(tenantId, z.string().min(1).parse(id));
    revalidatePath(AUTOMATIONS_PATH);
    return { success: true, message: "Automatisation supprimée." };
  } catch (error) {
    return {
      success: false,
      message: errorMessage(error, "Impossible de supprimer l'automatisation."),
    };
  }
}

export async function moveAutomationRuleAction(
  id: string,
  direction: "up" | "down",
): Promise<ActionResult> {
  try {
    const { tenantId } = await requireAutomationUser();
    await moveAutomationRule(
      tenantId,
      z.string().min(1).parse(id),
      z.enum(["up", "down"]).parse(direction),
    );
    revalidatePath(AUTOMATIONS_PATH);
    return { success: true };
  } catch (error) {
    return {
      success: false,
      message: errorMessage(error, "Impossible de réordonner les automatisations."),
    };
  }
}
