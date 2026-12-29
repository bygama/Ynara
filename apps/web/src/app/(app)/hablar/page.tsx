import type { Metadata } from "next";
import { VoiceRedirect } from "@/components/frame/ShortcutRedirect";

export const metadata: Metadata = {
  title: "Hablar",
};

export default function HablarPage() {
  return <VoiceRedirect />;
}
