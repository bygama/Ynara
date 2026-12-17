"use client";

import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { cn } from "@/lib/cn";
import {
  createInviteErrorCopy,
  useCreateInvite,
  useDeactivateInvite,
  useInvites,
} from "../hooks/useInvites";
import { INVITE_MAX_USES_LIMIT, type InviteCodeOutT, type InviteCodeStatusT } from "../schemas";

const CONTROL_CLASS =
  "text-body-sm h-9 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-bg)] px-3 text-[var(--color-ink)] transition-colors duration-[var(--duration-fast)] ease-[var(--ease-out-soft)] hover:border-[var(--color-border-strong)]";

const STATUS_LABEL: Record<InviteCodeStatusT, string> = {
  active: "Activo",
  exhausted: "Sin cupo",
  expired: "Vencido",
  inactive: "Dado de baja",
};

const DATE_FORMAT = new Intl.DateTimeFormat("es-AR", { dateStyle: "medium" });

/** `YYYY-MM-DD` del input de fecha → fin de ese día en la hora local, como ISO con zona. */
function endOfLocalDay(date: string): string {
  return new Date(`${date}T23:59:59`).toISOString();
}

/**
 * Códigos de invitación del registro (solo se piden con `AUTH_INVITE_REQUIRED`): alta,
 * listado con su uso y baja.
 *
 * Escribe solo sobre `invite_codes` (tabla operativa, sin contenido de usuarios); la
 * otra escritura del panel es «Dar Premium» (`features/plans`). Los números (uso, cupo) van con
 * `tabular-nums`; los colores, por token.
 */
export function InvitesScreen() {
  return (
    <div className="flex flex-col gap-8">
      <CreateInviteForm />
      <InvitesTable />
    </div>
  );
}

function CreateInviteForm() {
  const codeId = useId();
  const maxUsesId = useId();
  const expiresId = useId();
  const [code, setCode] = useState("");
  const [maxUses, setMaxUses] = useState("10");
  const [expires, setExpires] = useState("");
  const create = useCreateInvite();

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    create.mutate(
      {
        code: code.trim() ? code : undefined,
        max_uses: Number(maxUses),
        expires_at: expires ? endOfLocalDay(expires) : undefined,
      },
      { onSuccess: () => setCode("") },
    );
  };

  return (
    <Card className="flex flex-col gap-5">
      <header className="flex flex-col gap-1">
        <h2 className="text-subtitle text-[var(--color-ink-deep)]">Nuevo código</h2>
        <p className="text-body-sm text-[var(--color-ink-soft)]">
          Sin código, se genera uno al azar. El cupo es la cantidad de cuentas que puede crear.
        </p>
      </header>
      <form onSubmit={onSubmit} className="flex flex-wrap items-end gap-4">
        <label htmlFor={codeId} className="flex flex-col gap-1.5">
          <span className="text-caption text-[var(--color-ink-soft)]">Código (opcional)</span>
          <input
            id={codeId}
            type="text"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            maxLength={32}
            placeholder="PROFES-UNSAM"
            autoComplete="off"
            spellCheck={false}
            className={cn(CONTROL_CLASS, "w-48 uppercase")}
          />
        </label>
        <label htmlFor={maxUsesId} className="flex flex-col gap-1.5">
          <span className="text-caption text-[var(--color-ink-soft)]">Cupo</span>
          <input
            id={maxUsesId}
            type="number"
            min={1}
            max={INVITE_MAX_USES_LIMIT}
            required
            value={maxUses}
            onChange={(e) => setMaxUses(e.target.value)}
            className={cn(CONTROL_CLASS, "w-28 tabular-nums")}
          />
        </label>
        <label htmlFor={expiresId} className="flex flex-col gap-1.5">
          <span className="text-caption text-[var(--color-ink-soft)]">Vence (opcional)</span>
          <input
            id={expiresId}
            type="date"
            value={expires}
            onChange={(e) => setExpires(e.target.value)}
            className={cn(CONTROL_CLASS, "tabular-nums")}
          />
        </label>
        <Button type="submit" disabled={create.isPending}>
          {create.isPending ? "Creando…" : "Crear código"}
        </Button>
      </form>
      <div aria-live="polite" className="text-body-sm">
        {create.isError ? (
          <p className="text-[var(--color-error)]">{createInviteErrorCopy(create.error)}</p>
        ) : create.data ? (
          <p className="text-[var(--color-ink-soft)]">
            Creado:{" "}
            <span className="font-mono text-[var(--color-ink-deep)]">{create.data.code}</span>
          </p>
        ) : null}
      </div>
    </Card>
  );
}

function InvitesTable() {
  const { data, isPending, isError } = useInvites();
  const deactivate = useDeactivateInvite();
  // La baja no tiene vuelta atrás desde el panel: se confirma en la misma fila.
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  // Fila cuyo botón "Dar de baja" recupera el foco (al cancelar o si la baja falla).
  const [returnFocusId, setReturnFocusId] = useState<string | null>(null);
  // Código recién dado de baja: se anuncia y el foco pasa al aviso (su fila ya no
  // tiene botón).
  const [doneCode, setDoneCode] = useState<string | null>(null);
  const statusRef = useRef<HTMLDivElement>(null);

  if (isPending) {
    return <p className="text-body-sm text-[var(--color-ink-soft)]">Cargando códigos…</p>;
  }
  if (isError) {
    return (
      <p className="text-body-sm text-[var(--color-error)]">
        No pudimos cargar los códigos. Reintentá en un momento.
      </p>
    );
  }
  if (data.items.length === 0) {
    return (
      <p className="text-body-sm text-[var(--color-ink-soft)]">
        Todavía no hay códigos. Solo hacen falta si el registro exige invitación.
      </p>
    );
  }

  const failedCode = deactivate.isError
    ? data.items.find((invite) => invite.id === deactivate.variables)?.code
    : undefined;

  return (
    <div className="flex flex-col gap-3">
      <div ref={statusRef} tabIndex={-1} aria-live="polite" className="text-body-sm outline-none">
        {deactivate.isError ? (
          <p className="text-[var(--color-error)]">
            {failedCode
              ? `No pudimos dar de baja el código ${failedCode}. Reintentá en un momento.`
              : "No pudimos dar de baja el código. Reintentá en un momento."}
          </p>
        ) : doneCode ? (
          <p className="text-[var(--color-ink-soft)]">Código {doneCode} dado de baja.</p>
        ) : null}
      </div>
      <div className="overflow-x-auto rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-bg)]">
        <table className="w-full text-left text-body-sm">
          <thead className="text-caption text-[var(--color-ink-soft)]">
            <tr className="border-b border-[var(--color-border)]">
              <th scope="col" className="px-4 py-3 font-normal">
                Código
              </th>
              <th scope="col" className="px-4 py-3 font-normal">
                Uso
              </th>
              <th scope="col" className="px-4 py-3 font-normal">
                Estado
              </th>
              <th scope="col" className="px-4 py-3 font-normal">
                Vence
              </th>
              <th scope="col" className="px-4 py-3 font-normal">
                Creado
              </th>
              <th scope="col" className="px-4 py-3 font-normal">
                <span className="sr-only">Acciones</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {data.items.map((invite) => (
              <InviteRow
                key={invite.id}
                invite={invite}
                pending={deactivate.isPending && deactivate.variables === invite.id}
                busy={deactivate.isPending}
                confirming={confirmingId === invite.id}
                returnFocus={returnFocusId === invite.id}
                onAskConfirm={() => {
                  deactivate.reset();
                  setDoneCode(null);
                  setReturnFocusId(null);
                  setConfirmingId(invite.id);
                }}
                onCancel={() => {
                  setConfirmingId(null);
                  setReturnFocusId(invite.id);
                }}
                onDeactivate={() =>
                  deactivate.mutate(invite.id, {
                    onSuccess: () => {
                      setDoneCode(invite.code);
                      statusRef.current?.focus();
                    },
                    onError: () => setReturnFocusId(invite.id),
                    onSettled: () => setConfirmingId(null),
                  })
                }
              />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function InviteRow({
  invite,
  pending,
  busy,
  confirming,
  returnFocus,
  onAskConfirm,
  onCancel,
  onDeactivate,
}: {
  invite: InviteCodeOutT;
  /** La baja de ESTA fila está en curso. */
  pending: boolean;
  /** Hay una baja en curso (de cualquier fila): no se abre otra confirmación. */
  busy: boolean;
  confirming: boolean;
  returnFocus: boolean;
  onAskConfirm: () => void;
  onCancel: () => void;
  onDeactivate: () => void;
}) {
  const warningId = useId();
  const confirmRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  // El foco sigue a la acción: a "Confirmar baja" al abrir la confirmación, y de
  // vuelta a "Dar de baja" al cancelar (o si la baja falla).
  useEffect(() => {
    if (confirming) confirmRef.current?.focus();
  }, [confirming]);
  useEffect(() => {
    if (returnFocus && !confirming) triggerRef.current?.focus();
  }, [returnFocus, confirming]);

  return (
    <tr className="border-b border-[var(--color-border)] last:border-b-0">
      <td className="px-4 py-3 font-mono text-[var(--color-ink-deep)]">{invite.code}</td>
      <td className="px-4 py-3 tabular-nums text-[var(--color-ink)]">
        {invite.uses} / {invite.max_uses}
      </td>
      <td
        className={cn(
          "px-4 py-3",
          invite.status === "active" ? "text-[var(--color-ink)]" : "text-[var(--color-ink-soft)]",
        )}
      >
        {STATUS_LABEL[invite.status]}
      </td>
      <td className="px-4 py-3 tabular-nums text-[var(--color-ink-soft)]">
        {invite.expires_at ? DATE_FORMAT.format(new Date(invite.expires_at)) : "Sin vencimiento"}
      </td>
      <td className="px-4 py-3 tabular-nums text-[var(--color-ink-soft)]">
        {DATE_FORMAT.format(new Date(invite.created_at))}
      </td>
      <td className="px-4 py-3 text-right">
        {!invite.is_active ? null : confirming ? (
          <div className="flex items-center justify-end gap-2">
            <span id={warningId} className="text-caption text-[var(--color-ink-soft)]">
              No se puede deshacer.
            </span>
            <Button
              ref={confirmRef}
              variant="secondary"
              onClick={onDeactivate}
              disabled={pending}
              aria-describedby={warningId}
              aria-label={
                pending
                  ? `Dando de baja el código ${invite.code}`
                  : `Confirmar baja del código ${invite.code}`
              }
            >
              {pending ? "Dando de baja…" : "Confirmar baja"}
            </Button>
            <Button variant="ghost" onClick={onCancel} disabled={pending}>
              Cancelar
            </Button>
          </div>
        ) : (
          <Button
            ref={triggerRef}
            variant="ghost"
            onClick={onAskConfirm}
            disabled={busy}
            aria-label={`Dar de baja el código ${invite.code}`}
          >
            Dar de baja
          </Button>
        )}
      </td>
    </tr>
  );
}
