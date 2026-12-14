"use client";

import { Calendar, type CalendarPreset } from "./calendar";
import { useT } from "@/client/i18n";

export type DatePickerProps = {
  /** The date (controlled); null for none yet. */
  value?: Date | null;
  /** The starting date when uncontrolled (none, if left out). */
  defaultValue?: Date | null;
  /** Called with the picked date. */
  onValueChange?: (value: Date) => void;
  /** What the trigger says while no date is picked. */
  placeholder?: string;
  /** Quick picks above the month. */
  presets?: CalendarPreset[];
  /** The panel's accessible name. */
  panelLabel?: string;
  /** Ids of what names the field (its label): the trigger reads as "<label> <date>". */
  "aria-labelledby"?: string;
  className?: string;
};

const PRESET_DAYS = [0, 1, 7] as const;

/**
 * Date picker. One date, with quick presets (Today, Tomorrow, Next week):
 * the Calendar in single mode. It drops open like fabric; a click picks the
 * date and it closes.
 */
export function DatePicker({ presets, placeholder, ...props }: DatePickerProps) {
  const t = useT();
  const resolvedPresets: CalendarPreset[] =
    presets ?? [
      { label: t("fabric.calendar.today"), days: PRESET_DAYS[0] },
      { label: t("fabric.calendar.tomorrow"), days: PRESET_DAYS[1] },
      { label: t("fabric.calendar.nextWeek"), days: PRESET_DAYS[2] },
    ];
  return (
    <Calendar
      mode="single"
      presets={resolvedPresets}
      placeholder={placeholder ?? t("fabric.calendar.placeholder")}
      {...props}
    />
  );
}
