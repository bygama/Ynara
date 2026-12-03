import { useQueryClient } from "@tanstack/react-query";
import { useDeleteAccount } from "@ynara/core/features/profile";
import { Redirect, useRouter } from "expo-router";
import { useRef, useState } from "react";
import { AccessibilityInfo, Pressable, ScrollView, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Button } from "@/components/ui/Button";
import { LivingField } from "@/components/ui/LivingField";
import { Text } from "@/components/ui/Text";
import { TextField } from "@/components/ui/TextField";
import { clearMobileSession } from "@/lib/session";
import { useUserStore } from "@/stores/user";
import { confirmAccountDeletion } from "./deleteAccount";

/**
 * Pantalla **Borrar mi cuenta** (`DELETE /v1/users/me`): inmediato, total e
 * irreversible. Espeja el `DeleteAccountDialog` de la web: explica qué se borra y pide
 * la contraseña actual. Es una pantalla y no un `BottomSheet` para que el campo quede
 * arriba, lejos del teclado.
 *
 * Tras el 204 limpia la sesión local SIN volver a llamar al logout (el backend ya
 * revocó la sesión; un logout daría 401) y sale a la bienvenida, como el cierre de
 * sesión.
 *
 * Mientras corre el pedido se apagan el campo, «Cancelar» y el volver de arriba. El
 * atrás del sistema queda libre a propósito: el cliente HTTP no tiene timeout y
 * bloquearlo dejaría a la persona atrapada si la red se cuelga. Si se va con el pedido
 * en vuelo y el 204 llega después, igual se limpia la sesión y sale a la bienvenida.
 */
export function DeleteAccountScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const token = useUserStore((s) => s.token);
  const deleteAccount = useDeleteAccount();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string>();
  // Guard del doble toque: `isPending` recién cambia en el próximo render.
  const inFlight = useRef(false);

  const pending = deleteAccount.isPending;
  const canConfirm = password !== "" && !pending;

  async function handleConfirm() {
    if (!canConfirm || inFlight.current) return;
    inFlight.current = true;
    setError(undefined);
    const message = await confirmAccountDeletion(password, {
      deleteAccount: (input) => deleteAccount.mutateAsync(input),
      onDeleted: () => {
        clearMobileSession(queryClient, { revokeRemote: false });
        // Saca esta pantalla y los tabs de abajo: desde la bienvenida no se vuelve.
        if (router.canDismiss()) router.dismissAll();
        router.replace("/welcome");
      },
    });
    // Éxito o error, la mutation no se queda con la contraseña en sus `variables`.
    deleteAccount.reset();
    inFlight.current = false;
    if (message === null) return;
    setError(message);
    // El lector de pantalla no lee solo un texto que aparece: se anuncia.
    AccessibilityInfo.announceForAccessibility(message);
  }

  // Sin sesión no hay cuenta que borrar (se venció con la pantalla abierta).
  if (!token) return <Redirect href="/welcome" />;

  return (
    <View className="flex-1 bg-bg-canvas">
      <LivingField variant="depth" />
      <SafeAreaView className="flex-1" edges={["top"]}>
        <ScrollView contentContainerClassName="gap-6 px-6 py-8" keyboardShouldPersistTaps="handled">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Volver a Tú"
            hitSlop={12}
            onPress={() => router.back()}
            disabled={pending}
            className="self-start"
          >
            <Text className="text-button text-ink-soft">‹ Tú</Text>
          </Pressable>

          <Text className="text-title font-display text-ink-deep">Borrar mi cuenta</Text>

          <View className="gap-2">
            <Text className="text-body text-ink">
              Se borra todo: tu cuenta, tu memoria, tus conversaciones, tu agenda, tus tareas y tus
              recordatorios. No hay forma de recuperarlo.
            </Text>
            <Text className="text-body-sm text-ink-soft">
              Si querés guardar una copia de tu memoria, antes exportala con «Exportar mi memoria».
            </Text>
          </View>

          <TextField
            label="Tu contraseña"
            value={password}
            onChangeText={(t) => {
              setPassword(t);
              setError(undefined);
            }}
            secureTextEntry
            autoCapitalize="none"
            autoComplete="current-password"
            returnKeyType="go"
            onSubmitEditing={handleConfirm}
            editable={!pending}
            error={error}
          />

          {/* Apilados, como el diálogo de la web en ancho de celular: lado a lado,
              «Borrar mi cuenta» no entra en una línea en pantallas angostas. */}
          <View className="gap-3">
            <Button variant="danger" onPress={handleConfirm} disabled={!canConfirm}>
              {pending ? "Borrando…" : "Borrar mi cuenta"}
            </Button>
            <Button variant="ghost" onPress={() => router.back()} disabled={pending}>
              Cancelar
            </Button>
          </View>
        </ScrollView>
      </SafeAreaView>
    </View>
  );
}
