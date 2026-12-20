import { registerInviteTab } from '~/components/Social/slots';
import ConversationPersonas from './ConversationPersonas';
import PersonaMemoryTab from './PersonaMemoryTab';
import PersonasPanel from './PersonasPanel';

/* Personas join a conversation from the same invite dialog as people. */
registerInviteTab({
  id: 'personas',
  labelKey: 'com_ui_personas',
  render: ({ conversationId, isOwner }) => (
    <ConversationPersonas conversationId={conversationId} canManage={isOwner} />
  ),
});

/** The sidebar panel, with the memory tab of the persona whose home chat is open. */
export default function PersonasSidebarPanel() {
  return (
    <PersonasPanel memoryTab={(persona) => <PersonaMemoryTab personaId={persona.personaId} />} />
  );
}
