import { contentPartsRenderer } from '@librechat/chat/components';
import { registerHighlightLanguages } from '@librechat/chat/react';
import { registerExtraLanguages } from '~/utils/highlightLanguages';
import { setAppContentParts } from './Parts/slots';
import { contentSlots } from './ContentParts';

/** Fills the parts host's content slot with the chat package's renderer and this app's slots. */
setAppContentParts(contentPartsRenderer(contentSlots));

/** OpenSCAD and other grammars past lowlight's common set, for fences and tool rows alike. */
registerHighlightLanguages(registerExtraLanguages);
