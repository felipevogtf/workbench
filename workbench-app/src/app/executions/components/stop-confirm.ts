import type { ConfirmOptions } from '@shared/ui/confirm-dialog/confirm-dialog';

/** El aviso antes de detener una ejecución: el mismo en el organizador y en la página de la ejecución. */
export const STOP_EXECUTION_CONFIRM: ConfirmOptions = {
  title: 'Detener la ejecución',
  message:
    'Se detiene lo que esté en curso, se bajan los contenedores del proyecto y se borra la carpeta de trabajo. ' +
    'Los tickets ya terminados quedan guardados en la rama; lo que esté a medio hacer se pierde.',
  confirmLabel: 'Detener',
  tone: 'danger',
};
