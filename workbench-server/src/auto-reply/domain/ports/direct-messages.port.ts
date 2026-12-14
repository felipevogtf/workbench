/** Un mensaje de la conversación directa entre el usuario y un contacto. */
export interface DirectMessage {
  /** Identifica el mensaje y lo ordena (`ts` de Slack). */
  ts: string;
  /** `other`: ni el usuario ni el contacto (un bot, por ejemplo). */
  from: 'me' | 'contact' | 'other';
  /** Vacío si el mensaje no trae texto. */
  text: string;
  /** Un aviso del sistema (alguien entró, cambió el tema…), no algo que se haya escrito. */
  system: boolean;
}

/** Las conversaciones directas del usuario con sus contactos. Lo que se envía sale a su nombre. */
export interface DirectMessagesPort {
  /** Sin credenciales no está habilitado, y los demás métodos fallan. */
  isEnabled(): boolean;
  /** El identificador de la conversación con un contacto. */
  channelOf(userId: string): Promise<string>;
  /** Lo escrito después de `since`, del más antiguo al más nuevo. */
  since(userId: string, since: string): Promise<DirectMessage[]>;
  /** Los últimos `limit` mensajes, del más antiguo al más nuevo. */
  latest(userId: string, limit: number): Promise<DirectMessage[]>;
  send(userId: string, text: string): Promise<void>;
}

export const DIRECT_MESSAGES_PORT = Symbol('DIRECT_MESSAGES_PORT');
