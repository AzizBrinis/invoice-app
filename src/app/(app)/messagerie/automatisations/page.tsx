import { requireAppSectionAccess } from "@/lib/authorization";
import { getMessagingSettingsSummary } from "@/server/messaging";
import {
  listAutomationActivity,
  listAutomationRules,
} from "@/server/messaging-automations";
import { listSavedResponses } from "@/server/messaging-responses";
import { AutomationsClient } from "@/app/(app)/messagerie/_components/automations-client";

export const dynamic = "force-dynamic";

export default async function AutomatisationsPage() {
  const user = await requireAppSectionAccess("messaging", {
    redirectOnFailure: true,
  });
  const tenantId = user.activeTenantId ?? user.tenantId ?? user.id;
  const [rules, activity, savedResponses, summary] = await Promise.all([
    listAutomationRules(tenantId),
    listAutomationActivity(tenantId, 30),
    listSavedResponses(),
    getMessagingSettingsSummary(tenantId),
  ]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-zinc-900 dark:text-zinc-100">
          Automatisations
        </h1>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          Répondez automatiquement avec vos réponses enregistrées et transférez
          les nouveaux e-mails selon leur expéditeur, leur objet ou leur contenu.
          Chaque nouvel e-mail est traité en moins d&apos;une minute, et dès
          son arrivée lorsque la messagerie est ouverte.
        </p>
      </div>
      <AutomationsClient
        rules={rules}
        activity={activity}
        savedResponses={savedResponses.map((response) => ({
          id: response.id,
          title: response.title,
          format: response.format,
        }))}
        settings={{
          configured: summary.imapConfigured && summary.smtpConfigured,
          autoReplyEnabled: summary.autoReplyEnabled,
          vacationModeEnabled: summary.vacationModeEnabled,
          vacationEndDate: summary.vacationEndDate,
          autoForwardEnabled: summary.autoForwardEnabled,
          autoForwardRecipients: summary.autoForwardRecipients,
        }}
      />
    </div>
  );
}
