import { useAtom } from 'jotai';
import { Dropdown } from '@librechat/client';
import { DEFAULT_TOOL_VERBOSITY, TOOL_VERBOSITIES, isToolVerbosity } from '@librechat/chat';
import { VERBOSITY_LABEL } from '~/components/Chat/ToolVerbosity';
import { toolVerbosityDefaultAtom } from '~/store/toolVerbosity';
import { useLocalize } from '~/hooks';

/** The level every chat starts at; a chat's own choice in its header outranks it. */
export default function ToolVerbositySelector() {
  const localize = useLocalize();
  const [level, setLevel] = useAtom(toolVerbosityDefaultAtom);
  const options = TOOL_VERBOSITIES.map((value) => ({
    value,
    label: localize(VERBOSITY_LABEL[value]),
  }));
  const labelId = 'tool-detail-default-label';
  return (
    <div className="flex w-full flex-wrap items-center justify-between gap-2">
      <div id={labelId}>{localize('com_nav_tool_detail_default')}</div>
      <Dropdown
        value={isToolVerbosity(level) ? level : DEFAULT_TOOL_VERBOSITY}
        options={options}
        onChange={(value) => {
          if (isToolVerbosity(value)) {
            setLevel(value);
          }
        }}
        testId="tool-detail-default"
        sizeClasses="w-[150px]"
        className="z-50"
        aria-labelledby={labelId}
      />
    </div>
  );
}
