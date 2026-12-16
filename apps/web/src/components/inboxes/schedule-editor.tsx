"use client";

import { FiPlus as Plus, FiTrash2 as Trash2 } from "react-icons/fi";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  crossesMidnight,
  type FieldErrors,
  type InboxSchedule,
  type ScheduleRange,
  WEEKDAYS,
  type Weekday,
} from "@/lib/inboxes";

const DEFAULT_RANGE: ScheduleRange = { start: "09:00", end: "18:00" };

// O campo de hora não mostra 24:00: "00:00" no fim vale como meia-noite do fim do dia.
const endToInput = (end: string) => (end === "24:00" ? "00:00" : end);
const endFromInput = (value: string) => (value === "00:00" ? "24:00" : value);

/**
 * Horário da caixa por dia da semana, no fuso do workspace: cada dia aberto tem uma ou mais
 * faixas; fim antes do início atravessa a meia-noite (ex.: 22:00 às 02:00).
 */
export function ScheduleEditor({
  value,
  onChange,
  errors,
  disabled,
}: {
  value: InboxSchedule;
  onChange: (schedule: InboxSchedule) => void;
  errors: FieldErrors;
  disabled?: boolean;
}) {
  function setDay(day: Weekday, ranges: ScheduleRange[]) {
    onChange({ days: { ...value.days, [day]: ranges } });
  }

  return (
    <ul aria-label="Horário por dia" className="divide-y divide-border/70">
      {WEEKDAYS.map(({ day, label }) => {
        const ranges = value.days[day] ?? [];
        const open = ranges.length > 0;
        const switchId = `horario-dia-${day}`;
        return (
          <li key={day} className="flex flex-col gap-3 py-3 first:pt-0 last:pb-0 sm:flex-row">
            <div className="flex items-center gap-3 sm:w-40 sm:shrink-0 sm:pt-1.5">
              <Switch
                id={switchId}
                checked={open}
                disabled={disabled}
                onCheckedChange={(on) => setDay(day, on ? [{ ...DEFAULT_RANGE }] : [])}
              />
              <label htmlFor={switchId} className="text-body font-medium">
                {label}
              </label>
            </div>
            {open ? (
              <div className="min-w-0 flex-1 space-y-2">
                {ranges.map((r, i) => {
                  const error = errors[`schedule.days.${day}.${i}`];
                  const key = `${day}-${i}`;
                  return (
                    <div key={key} className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Input
                          type="time"
                          aria-label={`${label}, faixa ${i + 1}, início`}
                          value={r.start}
                          disabled={disabled}
                          aria-invalid={error ? true : undefined}
                          className="w-32"
                          onChange={(e) =>
                            setDay(
                              day,
                              ranges.map((x, j) => (j === i ? { ...x, start: e.target.value } : x)),
                            )
                          }
                        />
                        <span className="text-body text-muted-foreground">às</span>
                        <Input
                          type="time"
                          aria-label={`${label}, faixa ${i + 1}, fim`}
                          value={endToInput(r.end)}
                          disabled={disabled}
                          aria-invalid={error ? true : undefined}
                          className="w-32"
                          onChange={(e) =>
                            setDay(
                              day,
                              ranges.map((x, j) =>
                                j === i ? { ...x, end: endFromInput(e.target.value) } : x,
                              ),
                            )
                          }
                        />
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Remover faixa ${i + 1} de ${label}`}
                          disabled={disabled}
                          onClick={() =>
                            setDay(
                              day,
                              ranges.filter((_, j) => j !== i),
                            )
                          }
                        >
                          <Trash2 />
                        </Button>
                      </div>
                      {error ? (
                        <p className="text-footnote text-destructive">{error}</p>
                      ) : crossesMidnight(r) ? (
                        <p className="text-footnote text-muted-foreground">
                          Termina no dia seguinte.
                        </p>
                      ) : null}
                    </div>
                  );
                })}
                {ranges.length < 10 ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={disabled}
                    onClick={() => setDay(day, [...ranges, { start: "19:00", end: "22:00" }])}
                  >
                    <Plus data-icon="inline-start" />
                    Adicionar faixa
                  </Button>
                ) : null}
              </div>
            ) : (
              <p className="text-body text-muted-foreground sm:pt-1.5">Fechado</p>
            )}
          </li>
        );
      })}
    </ul>
  );
}
