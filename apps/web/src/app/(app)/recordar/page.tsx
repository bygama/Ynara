import type { Metadata } from "next";
import { ReminderRedirect } from "@/components/frame/ShortcutRedirect";

export const metadata: Metadata = {
  title: "Nuevo recordatorio",
};

export default function RecordarPage() {
  return <ReminderRedirect />;
}
