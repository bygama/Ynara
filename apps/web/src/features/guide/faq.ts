/**
 * Preguntas frecuentes (se abren desde «Ayuda» en Vos). Como la guía: solo lo que la app
 * hace hoy, y dónde está cada cosa con el nombre que tiene en la pantalla.
 */
export const FAQ: readonly { id: string; question: string; answer: string }[] = [
  {
    id: "avisos",
    question: "¿Por qué no me llegan los avisos?",
    answer:
      "Se prenden en cada dispositivo, en Vos, en «Avisos». Si ahí dice que están bloqueados, permitilos en los ajustes del navegador. En iPhone llegan solo si agregás Ynara a la pantalla de inicio.",
  },
  {
    id: "agendar",
    question: "Te pedí algo y no lo agendaste. ¿Por qué?",
    answer:
      "Los eventos, los pendientes y los recordatorios los anoto en Productividad. En Estudio, Bienestar y Vida charlamos, pero no toco tu agenda. Donde escribís ves el modo, y lo podés cambiar.",
  },
  {
    id: "memoria",
    question: "¿Cómo cambio o borro algo que recordás de mí?",
    answer:
      "En Memoria, abrí el recuerdo y tocá «Corregir» u «Olvidar». Para que no guarde nada nuevo, prendé «Pausar la memoria» en Vos, en «Datos y privacidad».",
  },
  {
    id: "dispositivos",
    question: "¿Por qué no veo mis charlas en otro dispositivo?",
    answer:
      "La lista de charlas queda en el navegador donde charlaste. Tu agenda, tus pendientes y tu memoria sí están en todos.",
  },
  {
    id: "calendario",
    question: "¿Escribís en mi Google Calendar?",
    answer:
      "No. Si lo conectás, leo tus eventos para mostrártelos en Hoy y en Agenda y tenerlos en cuenta cuando charlamos. Lo que agendás acá queda acá.",
  },
  {
    id: "tope",
    question: "Llegué al tope de hoy. ¿Cuándo vuelve?",
    answer:
      "A la medianoche, hora de Argentina. Cuánto usaste lo ves en Vos, en «Plan». Tu agenda, tus pendientes y tu memoria siguen andando.",
  },
  {
    id: "contrasena",
    question: "Me olvidé la contraseña. ¿Qué hago?",
    answer:
      "En la pantalla de entrada tocá «¿Te olvidaste la contraseña?» y te mando un código a tu mail. Si entrás con Google, no la necesitás.",
  },
];
