"use client";

import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowDown,
  ArrowUp,
  Forward,
  Pencil,
  Plus,
  RefreshCw,
  Reply,
  Trash2,
  Workflow,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { useToast } from "@/components/ui/toast-provider";
import {
  deleteAutomationRuleAction,
  moveAutomationRuleAction,
  saveAutomationRuleAction,
  toggleAutomationRuleAction,
  type AutomationRuleFormInput,
} from "@/app/(app)/messagerie/automation-actions";
import {
  AUTOMATION_CONDITION_FIELDS,
  AUTOMATION_CONDITION_OPERATORS,
  AUTOMATION_DEFAULT_COOLDOWN_HOURS,
  AUTOMATION_DEFAULT_REPLY_SUBJECT,
  AUTOMATION_FIELD_LABELS,
  AUTOMATION_MAX_CONDITIONS,
  AUTOMATION_OPERATOR_LABELS,
  AUTOMATION_TEMPLATE_PLACEHOLDERS,
  describeAutomationRule,
  type AutomationCondition,
  type AutomationRule,
} from "@/lib/messaging/automation-rules";
import type { AutomationActivityEntry } from "@/server/messaging-automations";

type SavedResponseOption = {
  id: string;
  title: string;
  format: "PLAINTEXT" | "HTML";
};

type AutomationSettingsOverview = {
  configured: boolean;
  autoReplyEnabled: boolean;
  vacationModeEnabled: boolean;
  vacationEndDate: string | null;
  autoForwardEnabled: boolean;
  autoForwardRecipients: string[];
};

type AutomationsClientProps = {
  rules: AutomationRule[];
  activity: AutomationActivityEntry[];
  savedResponses: SavedResponseOption[];
  settings: AutomationSettingsOverview;
};

type ReplySource = "saved" | "custom";

type DraftRule = AutomationRuleFormInput & {
  replySource: ReplySource;
  forwardRecipientsText: string;
};

const STATUS_META: Record<
  AutomationActivityEntry["status"],
  { label: string; variant: BadgeProps["variant"] }
> = {
  SENT: { label: "Envoyé", variant: "success" },
  SENDING: { label: "En cours", variant: "info" },
  FAILED: { label: "Échec", variant: "danger" },
  SKIPPED: { label: "Ignoré", variant: "neutral" },
};

function emptyDraft(): DraftRule {
  return {
    name: "",
    enabled: true,
    matchMode: "all",
    conditions: [{ field: "subject", operator: "contains", value: "" }],
    replyEnabled: true,
    replySavedResponseId: null,
    replySubject: AUTOMATION_DEFAULT_REPLY_SUBJECT,
    replyBody: "",
    replyFormat: "PLAINTEXT",
    replyCooldownHours: AUTOMATION_DEFAULT_COOLDOWN_HOURS,
    forwardEnabled: false,
    forwardRecipients: [],
    stopProcessing: false,
    replySource: "custom",
    forwardRecipientsText: "",
  };
}

function draftFromRule(rule: AutomationRule): DraftRule {
  return {
    id: rule.id,
    name: rule.name,
    enabled: rule.enabled,
    matchMode: rule.matchMode,
    conditions: rule.conditions.length ? rule.conditions : [],
    replyEnabled: rule.replyEnabled,
    replySavedResponseId: rule.replySavedResponseId,
    replySubject: rule.replySubject || AUTOMATION_DEFAULT_REPLY_SUBJECT,
    replyBody: rule.replyBody,
    replyFormat: rule.replyFormat,
    replyCooldownHours: rule.replyCooldownHours,
    forwardEnabled: rule.forwardEnabled,
    forwardRecipients: rule.forwardRecipients,
    stopProcessing: rule.stopProcessing,
    replySource: rule.replySavedResponseId ? "saved" : "custom",
    forwardRecipientsText: rule.forwardRecipients.join("\n"),
  };
}

function formatDateTime(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("fr-FR", {
    dateStyle: "short",
    timeStyle: "short",
  }).format(date);
}

function SectionCard({
  title,
  children,
  actions,
}: {
  title: string;
  children: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <section className="space-y-4 rounded-lg border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
          {title}
        </h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

function Toggle({
  id,
  checked,
  onChange,
  label,
  description,
}: {
  id: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
  description?: string;
}) {
  return (
    <label htmlFor={id} className="flex cursor-pointer items-start gap-3">
      <input
        id={id}
        type="checkbox"
        className="mt-1 h-4 w-4 rounded border-zinc-300 text-blue-600 focus:ring-blue-500 dark:border-zinc-700"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>
        <span className="block text-sm font-medium text-zinc-800 dark:text-zinc-200">
          {label}
        </span>
        {description ? (
          <span className="block text-xs text-zinc-500 dark:text-zinc-400">
            {description}
          </span>
        ) : null}
      </span>
    </label>
  );
}

function RuleEditor({
  initial,
  savedResponses,
  onCancel,
  onSaved,
}: {
  initial: DraftRule;
  savedResponses: SavedResponseOption[];
  onCancel: () => void;
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState<DraftRule>(initial);
  const [saving, setSaving] = useState(false);
  const { addToast } = useToast();
  const isEdit = Boolean(initial.id);

  const update = <K extends keyof DraftRule>(key: K, value: DraftRule[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const updateCondition = (index: number, patch: Partial<AutomationCondition>) =>
    setDraft((current) => ({
      ...current,
      conditions: current.conditions.map((condition, position) =>
        position === index ? { ...condition, ...patch } : condition,
      ),
    }));

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      const useSaved = draft.replySource === "saved";
      const payload: AutomationRuleFormInput = {
        id: draft.id,
        name: draft.name,
        enabled: draft.enabled,
        matchMode: draft.matchMode,
        conditions: draft.conditions.filter((condition) => condition.value.trim().length),
        replyEnabled: draft.replyEnabled,
        replySavedResponseId: useSaved ? draft.replySavedResponseId : null,
        replySubject: draft.replySubject,
        replyBody: useSaved ? "" : draft.replyBody,
        replyFormat: "PLAINTEXT",
        replyCooldownHours: Number.isFinite(draft.replyCooldownHours)
          ? Math.max(0, Math.round(draft.replyCooldownHours))
          : AUTOMATION_DEFAULT_COOLDOWN_HOURS,
        forwardEnabled: draft.forwardEnabled,
        forwardRecipients: draft.forwardRecipientsText
          .split(/[\n,;]+/)
          .map((entry) => entry.trim())
          .filter(Boolean),
        stopProcessing: draft.stopProcessing,
      };
      const result = await saveAutomationRuleAction(payload);
      addToast({
        variant: result.success ? "success" : "error",
        title: result.message ?? (result.success ? "Enregistré." : "Erreur."),
      });
      if (result.success) {
        onSaved();
      }
    } catch {
      addToast({ variant: "error", title: "Impossible d'enregistrer l'automatisation." });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-5 rounded-lg border border-blue-200 bg-blue-50/40 p-5 dark:border-blue-500/30 dark:bg-blue-500/5"
    >
      <div className="flex items-center justify-between">
        <h3 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
          {isEdit ? "Modifier l'automatisation" : "Nouvelle automatisation"}
        </h3>
        <Button type="button" variant="ghost" onClick={onCancel} aria-label="Fermer">
          <X className="h-4 w-4" />
        </Button>
      </div>

      <div className="space-y-1">
        <label htmlFor="automation-name" className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
          Nom
        </label>
        <Input
          id="automation-name"
          value={draft.name}
          onChange={(event) => update("name", event.target.value)}
          placeholder="Ex. Demandes de devis"
          maxLength={120}
          required
        />
      </div>

      <fieldset className="space-y-3">
        <legend className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
          Quand un nouvel e-mail arrive
        </legend>
        <div className="flex flex-wrap items-center gap-2 text-sm text-zinc-600 dark:text-zinc-300">
          <span>et qu&apos;il remplit</span>
          <Select
            aria-label="Mode de correspondance"
            className="w-auto"
            value={draft.matchMode}
            onChange={(event) => update("matchMode", event.target.value as "all" | "any")}
          >
            <option value="all">toutes les conditions</option>
            <option value="any">au moins une condition</option>
          </Select>
        </div>
        {draft.conditions.length === 0 ? (
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            Aucune condition : l&apos;automatisation s&apos;applique à tous les nouveaux e-mails.
          </p>
        ) : null}
        {draft.conditions.map((condition, index) => (
          <div key={index} className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <Select
              aria-label="Champ"
              className="sm:w-44"
              value={condition.field}
              onChange={(event) =>
                updateCondition(index, {
                  field: event.target.value as AutomationCondition["field"],
                })
              }
            >
              {AUTOMATION_CONDITION_FIELDS.map((field) => (
                <option key={field} value={field}>
                  {AUTOMATION_FIELD_LABELS[field]}
                </option>
              ))}
            </Select>
            <Select
              aria-label="Opérateur"
              className="sm:w-44"
              value={condition.operator}
              onChange={(event) =>
                updateCondition(index, {
                  operator: event.target.value as AutomationCondition["operator"],
                })
              }
            >
              {AUTOMATION_CONDITION_OPERATORS.map((operator) => (
                <option key={operator} value={operator}>
                  {AUTOMATION_OPERATOR_LABELS[operator]}
                </option>
              ))}
            </Select>
            <Input
              aria-label="Valeur"
              value={condition.value}
              onChange={(event) => updateCondition(index, { value: event.target.value })}
              placeholder={
                condition.field === "from" ? "ex. @client.com" : "ex. devis"
              }
              maxLength={200}
            />
            <Button
              type="button"
              variant="ghost"
              aria-label="Retirer la condition"
              onClick={() =>
                update(
                  "conditions",
                  draft.conditions.filter((_, position) => position !== index),
                )
              }
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        ))}
        {draft.conditions.length < AUTOMATION_MAX_CONDITIONS ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() =>
              update("conditions", [
                ...draft.conditions,
                { field: "subject", operator: "contains", value: "" },
              ])
            }
          >
            <Plus className="mr-1 h-4 w-4" /> Ajouter une condition
          </Button>
        ) : null}
      </fieldset>

      <fieldset className="space-y-3 rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
        <Toggle
          id="automation-reply"
          checked={draft.replyEnabled}
          onChange={(value) => update("replyEnabled", value)}
          label="Répondre automatiquement"
          description="Remplace la réponse automatique générale pour les e-mails concernés."
        />
        {draft.replyEnabled ? (
          <div className="space-y-3 pl-7">
            <div className="flex flex-wrap gap-4 text-sm">
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="reply-source"
                  checked={draft.replySource === "saved"}
                  onChange={() => update("replySource", "saved")}
                  disabled={!savedResponses.length}
                />
                Réponse enregistrée
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="reply-source"
                  checked={draft.replySource === "custom"}
                  onChange={() => update("replySource", "custom")}
                />
                Message personnalisé
              </label>
            </div>
            {draft.replySource === "saved" ? (
              <div className="space-y-1">
                <Select
                  aria-label="Réponse enregistrée"
                  value={draft.replySavedResponseId ?? ""}
                  onChange={(event) =>
                    update("replySavedResponseId", event.target.value || null)
                  }
                  required
                >
                  <option value="">Choisir une réponse…</option>
                  {savedResponses.map((response) => (
                    <option key={response.id} value={response.id}>
                      {response.title}
                      {response.format === "HTML" ? " (HTML)" : ""}
                    </option>
                  ))}
                </Select>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Gérez vos modèles dans{" "}
                  <Link href="/messagerie/parametres#saved-responses" className="underline">
                    Paramètres › Réponses enregistrées
                  </Link>
                  . Les variables inconnues (ex. numéro de facture) sont retirées.
                </p>
              </div>
            ) : null}
            <div className="space-y-1">
              <label htmlFor="automation-reply-subject" className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
                Objet
              </label>
              <Input
                id="automation-reply-subject"
                value={draft.replySubject}
                onChange={(event) => update("replySubject", event.target.value)}
                maxLength={250}
              />
            </div>
            {draft.replySource === "custom" ? (
              <div className="space-y-1">
                <label htmlFor="automation-reply-body" className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
                  Message
                </label>
                <Textarea
                  id="automation-reply-body"
                  rows={6}
                  value={draft.replyBody}
                  onChange={(event) => update("replyBody", event.target.value)}
                  placeholder={"Bonjour {{sender_name}},\n\nMerci pour votre message…"}
                  required
                />
              </div>
            ) : null}
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Variables : {AUTOMATION_TEMPLATE_PLACEHOLDERS.join(" ")}
            </p>
            <div className="flex flex-wrap items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
              <span>Une seule réponse par expéditeur toutes les</span>
              <Input
                aria-label="Délai entre deux réponses (heures)"
                type="number"
                min={0}
                max={720}
                className="w-24"
                value={draft.replyCooldownHours}
                onChange={(event) =>
                  update("replyCooldownHours", Number.parseInt(event.target.value || "0", 10))
                }
              />
              <span>heures (0 = à chaque e-mail).</span>
            </div>
          </div>
        ) : null}
      </fieldset>

      <fieldset className="space-y-3 rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
        <Toggle
          id="automation-forward"
          checked={draft.forwardEnabled}
          onChange={(value) => update("forwardEnabled", value)}
          label="Transférer l'e-mail"
          description="L'e-mail d'origine est joint intact (pièces jointes comprises)."
        />
        {draft.forwardEnabled ? (
          <div className="space-y-1 pl-7">
            <Textarea
              aria-label="Adresses de transfert"
              rows={3}
              value={draft.forwardRecipientsText}
              onChange={(event) => update("forwardRecipientsText", event.target.value)}
              placeholder={"comptabilite@exemple.com\nassistant@exemple.com"}
              required
            />
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Une adresse par ligne, 10 maximum.
            </p>
          </div>
        ) : null}
      </fieldset>

      <div className="space-y-3">
        <Toggle
          id="automation-stop"
          checked={draft.stopProcessing}
          onChange={(value) => update("stopProcessing", value)}
          label="Ne pas appliquer les automatisations suivantes"
          description="Si cette automatisation s'applique, celles placées en dessous sont ignorées."
        />
        <Toggle
          id="automation-enabled"
          checked={draft.enabled}
          onChange={(value) => update("enabled", value)}
          label="Activée"
        />
      </div>

      <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="ghost" onClick={onCancel} disabled={saving}>
          Annuler
        </Button>
        <Button type="submit" loading={saving}>
          {isEdit ? "Enregistrer" : "Créer l'automatisation"}
        </Button>
      </div>
    </form>
  );
}

export function AutomationsClient({
  rules,
  activity,
  savedResponses,
  settings,
}: AutomationsClientProps) {
  const router = useRouter();
  const { addToast } = useToast();
  const [editing, setEditing] = useState<DraftRule | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [refreshing, startRefresh] = useTransition();

  const savedResponseTitles = useMemo(
    () => new Map(savedResponses.map((response) => [response.id, response.title])),
    [savedResponses],
  );

  const refresh = () => startRefresh(() => router.refresh());

  const runAction = async (
    id: string,
    action: () => Promise<{ success: boolean; message?: string }>,
    silentSuccess = false,
  ) => {
    setPendingId(id);
    try {
      const result = await action();
      if (!result.success || !silentSuccess) {
        addToast({
          variant: result.success ? "success" : "error",
          title: result.message ?? (result.success ? "Mis à jour." : "Erreur."),
        });
      }
      refresh();
    } catch {
      addToast({ variant: "error", title: "Action impossible." });
    } finally {
      setPendingId(null);
    }
  };

  const vacationActive =
    settings.vacationModeEnabled &&
    (!settings.vacationEndDate ||
      new Date(`${settings.vacationEndDate}T23:59:59`).getTime() >= Date.now());

  return (
    <div className="space-y-6">
      {!settings.configured ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
          Configurez IMAP et SMTP dans{" "}
          <Link href="/messagerie/parametres" className="font-medium underline">
            les paramètres de la messagerie
          </Link>{" "}
          pour que les automatisations puissent lire et envoyer des e-mails.
        </div>
      ) : null}

      <SectionCard title="Automatisations générales">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-sm font-medium text-zinc-900 dark:text-zinc-100">
                <Reply className="h-4 w-4" /> Réponse automatique
              </span>
              <Badge variant={settings.autoReplyEnabled || vacationActive ? "success" : "neutral"}>
                {vacationActive
                  ? "Mode vacances"
                  : settings.autoReplyEnabled
                    ? "Activée"
                    : "Désactivée"}
              </Badge>
            </div>
            <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
              Envoyée à tout nouvel e-mail qu&apos;aucune automatisation ci-dessous ne
              traite déjà par une réponse.
            </p>
          </div>
          <div className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-sm font-medium text-zinc-900 dark:text-zinc-100">
                <Forward className="h-4 w-4" /> Transfert de tous les e-mails
              </span>
              <Badge variant={settings.autoForwardEnabled ? "success" : "neutral"}>
                {settings.autoForwardEnabled ? "Activé" : "Désactivé"}
              </Badge>
            </div>
            <p className="mt-2 truncate text-xs text-zinc-500 dark:text-zinc-400">
              {settings.autoForwardEnabled && settings.autoForwardRecipients.length
                ? `Vers ${settings.autoForwardRecipients.join(", ")}`
                : "Transfère chaque nouvel e-mail à une liste fixe d'adresses."}
            </p>
          </div>
        </div>
        <Link
          href="/messagerie/parametres"
          className="inline-block text-sm font-medium text-blue-600 hover:underline dark:text-blue-400"
        >
          Modifier dans les paramètres de la messagerie
        </Link>
      </SectionCard>

      <SectionCard
        title="Automatisations par règle"
        actions={
          editing ? null : (
            <Button type="button" onClick={() => setEditing(emptyDraft())}>
              <Plus className="mr-1 h-4 w-4" /> Nouvelle automatisation
            </Button>
          )
        }
      >
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          Les règles sont appliquées de haut en bas. La première qui répond
          l&apos;emporte (une seule réponse par e-mail) ; les transferts de toutes
          les règles applicables s&apos;ajoutent. Les e-mails automatiques
          (no-reply, listes, accusés) ne reçoivent jamais de réponse.
        </p>

        {editing ? (
          <RuleEditor
            key={editing.id ?? "new"}
            initial={editing}
            savedResponses={savedResponses}
            onCancel={() => setEditing(null)}
            onSaved={() => {
              setEditing(null);
              refresh();
            }}
          />
        ) : null}

        {rules.length === 0 && !editing ? (
          <div className="rounded-xl border border-dashed border-zinc-300 p-8 text-center dark:border-zinc-700">
            <Workflow className="mx-auto h-10 w-10 text-zinc-400" />
            <h3 className="mt-3 text-base font-semibold text-zinc-900 dark:text-zinc-100">
              Aucune automatisation
            </h3>
            <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
              Exemple : répondre avec « Demande de devis reçue » quand l&apos;objet
              contient « devis », ou transférer les e-mails de @banque.tn à la
              comptabilité.
            </p>
          </div>
        ) : null}

        <ul className="space-y-3">
          {rules.map((rule, index) => {
            const busy = pendingId === rule.id;
            return (
              <li
                key={rule.id}
                className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800"
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-medium text-zinc-400">#{index + 1}</span>
                      <h3 className="font-semibold text-zinc-900 dark:text-zinc-100">
                        {rule.name}
                      </h3>
                      <Badge variant={rule.enabled ? "success" : "neutral"}>
                        {rule.enabled ? "Active" : "En pause"}
                      </Badge>
                      {rule.stopProcessing ? <Badge variant="info">Arrête la suite</Badge> : null}
                    </div>
                    <p className="text-sm text-zinc-600 dark:text-zinc-300">
                      Si : {describeAutomationRule(rule)}
                    </p>
                    {rule.replyEnabled ? (
                      <p className="flex items-center gap-1 text-sm text-zinc-600 dark:text-zinc-300">
                        <Reply className="h-3.5 w-3.5 shrink-0" />
                        Répond avec{" "}
                        {rule.replySavedResponseId
                          ? `« ${savedResponseTitles.get(rule.replySavedResponseId) ?? "réponse enregistrée"} »`
                          : "un message personnalisé"}
                        {rule.replyCooldownHours > 0
                          ? ` (max. 1 / expéditeur / ${rule.replyCooldownHours} h)`
                          : ""}
                      </p>
                    ) : null}
                    {rule.forwardEnabled ? (
                      <p className="flex items-center gap-1 truncate text-sm text-zinc-600 dark:text-zinc-300">
                        <Forward className="h-3.5 w-3.5 shrink-0" />
                        Transfère à {rule.forwardRecipients.join(", ")}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      aria-label="Monter"
                      disabled={index === 0 || pendingId !== null}
                      onClick={() =>
                        runAction(rule.id, () => moveAutomationRuleAction(rule.id, "up"), true)
                      }
                    >
                      <ArrowUp className="h-4 w-4" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      aria-label="Descendre"
                      disabled={index === rules.length - 1 || pendingId !== null}
                      onClick={() =>
                        runAction(rule.id, () => moveAutomationRuleAction(rule.id, "down"), true)
                      }
                    >
                      <ArrowDown className="h-4 w-4" />
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      loading={busy}
                      disabled={pendingId !== null}
                      onClick={() =>
                        runAction(rule.id, () =>
                          toggleAutomationRuleAction(rule.id, !rule.enabled),
                        )
                      }
                    >
                      {rule.enabled ? "Mettre en pause" : "Activer"}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      aria-label="Modifier"
                      disabled={pendingId !== null}
                      onClick={() => setEditing(draftFromRule(rule))}
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      aria-label="Supprimer"
                      disabled={pendingId !== null}
                      onClick={() => {
                        if (window.confirm(`Supprimer l'automatisation « ${rule.name} » ?`)) {
                          void runAction(rule.id, () => deleteAutomationRuleAction(rule.id));
                        }
                      }}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      </SectionCard>

      <SectionCard
        title="Activité récente"
        actions={
          <Button type="button" variant="secondary" loading={refreshing} onClick={refresh}>
            <RefreshCw className="mr-2 h-4 w-4" /> Actualiser
          </Button>
        }
      >
        {activity.length === 0 ? (
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            Aucune réponse ni transfert automatique pour l&apos;instant.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead className="text-xs uppercase text-zinc-500 dark:text-zinc-400">
                <tr>
                  <th className="py-2 pr-4 font-medium">Date</th>
                  <th className="py-2 pr-4 font-medium">Action</th>
                  <th className="py-2 pr-4 font-medium">E-mail reçu</th>
                  <th className="py-2 pr-4 font-medium">Destinataire(s)</th>
                  <th className="py-2 font-medium">Statut</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {activity.map((entry) => {
                  const meta = STATUS_META[entry.status];
                  return (
                    <tr key={entry.id} className="align-top">
                      <td className="whitespace-nowrap py-2 pr-4 text-zinc-500 dark:text-zinc-400">
                        {formatDateTime(entry.sentAt ?? entry.createdAt)}
                      </td>
                      <td className="py-2 pr-4 text-zinc-800 dark:text-zinc-200">
                        {entry.action === "REPLY" ? "Réponse" : "Transfert"}
                        <span className="block text-xs text-zinc-500 dark:text-zinc-400">
                          {entry.ruleName ?? entry.ruleKey}
                        </span>
                      </td>
                      <td className="max-w-xs py-2 pr-4 text-zinc-800 dark:text-zinc-200">
                        <span className="block truncate">{entry.subject || "(Sans objet)"}</span>
                        <span className="block truncate text-xs text-zinc-500 dark:text-zinc-400">
                          {entry.senderEmail ?? ""}
                        </span>
                      </td>
                      <td className="max-w-xs truncate py-2 pr-4 text-zinc-600 dark:text-zinc-300">
                        {entry.recipients.join(", ") || "—"}
                      </td>
                      <td className="py-2">
                        <Badge variant={meta.variant}>{meta.label}</Badge>
                        {entry.lastError && entry.status !== "SENT" ? (
                          <span className="mt-1 block max-w-xs text-xs text-zinc-500 dark:text-zinc-400">
                            {entry.lastError}
                          </span>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>
    </div>
  );
}
