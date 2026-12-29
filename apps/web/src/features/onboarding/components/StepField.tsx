import type { ComponentProps } from "react";
import { Input } from "@/components/kit/Field";
import { PasswordField, type PasswordRequirement } from "@/components/kit/PasswordField";
import { TextField } from "@/components/ui/TextField";
import { FEATURES } from "@/lib/features";

type Props = Omit<ComponentProps<typeof TextField>, "label"> & {
  label: string;
  /** Lo que se le pide a una contraseña nueva: a la vista en vez de en el texto de ejemplo. */
  requirements?: readonly PasswordRequirement[];
};

/** Un campo de la bienvenida: el del kit con el diseño nuevo, el de siempre si no. */
export function StepField({ requirements, ...props }: Props) {
  if (!FEATURES.newDesign) return <TextField {...props} />;
  if (props.type !== "password") return <Input {...props} />;
  const { type: _, placeholder, ...rest } = props;
  return (
    <PasswordField
      {...rest}
      placeholder={requirements ? undefined : placeholder}
      requirements={requirements}
    />
  );
}
