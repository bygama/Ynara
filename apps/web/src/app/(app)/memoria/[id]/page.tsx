import { MemoryLayerSchema } from "@ynara/shared-schemas";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { memoryHref } from "@/components/frame/links";
import { MemoryDetailRoute } from "@/features/memory/components/MemoryDetailRoute";
import { FEATURES } from "@/lib/features";

export const metadata: Metadata = {
  title: "Recuerdo",
};

// El detalle del backend necesita `{layer}/{ref}`, pero la ruta es de un solo
// segmento (`[id]` = ref); la capa viaja por query `?capa=`. La página extrae
// ambos y delega en el dispatcher cliente, que valida la capa y aplica los
// estados. Dynamic: el ref/capa salen del request, no se prerenderiza.
export const dynamic = "force-dynamic";

export default async function MemoriaDetallePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ capa?: string }>;
}) {
  // `params` y `searchParams` son Promises independientes → resolverlas en
  // paralelo en vez de en cascada (no hay dependencia entre una y otra).
  const [{ id }, { capa }] = await Promise.all([params, searchParams]);
  // Diseño nuevo: la hoja del recuerdo reemplaza al detalle. Los enlaces viejos
  // (búsqueda, timeline, marcadores) abren la misma hoja sobre Memoria. En una
  // costumbre el segmento es su `key` (texto de la persona): no se copia a la URL
  // final, se va a Memoria sin abrir nada (la URL nueva lleva el UUID).
  if (FEATURES.newDesign) {
    const layer = MemoryLayerSchema.safeParse(capa);
    redirect(
      layer.success && layer.data !== "procedural" ? memoryHref(id, layer.data) : "/memoria",
    );
  }
  return <MemoryDetailRoute memoryRef={id} rawLayer={capa} />;
}
