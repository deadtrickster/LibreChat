import { useAtom } from 'jotai';
import { Dropdown } from '@librechat/client';
import { DEFAULT_VERBOSITY, VERBOSITY_PROFILES, isVerbosityProfileName } from '@librechat/chat';
import { PROFILE_NAME, PROFILE_WHY } from '~/components/Chat/Verbosity';
import { verbosityDefaultAtom } from '~/store/verbosity';
import { useLocalize } from '~/hooks';

/** The profile every chat starts at; a chat's own choice in its header outranks it. */
export default function VerbositySelector() {
  const localize = useLocalize();
  const [name, setName] = useAtom(verbosityDefaultAtom);
  const options = VERBOSITY_PROFILES.map((p) => ({
    value: p.name,
    label: `${localize(PROFILE_NAME[p.name])} - ${localize(PROFILE_WHY[p.name])}`,
  }));
  const labelId = 'verbosity-default-label';
  return (
    <div className="flex w-full flex-wrap items-center justify-between gap-2">
      <div id={labelId}>{localize('com_nav_verbosity_default')}</div>
      <Dropdown
        value={isVerbosityProfileName(name) ? name : DEFAULT_VERBOSITY}
        options={options}
        onChange={(value) => {
          if (isVerbosityProfileName(value)) {
            setName(value);
          }
        }}
        testId="verbosity-default"
        sizeClasses="w-[220px]"
        className="z-50"
        aria-labelledby={labelId}
      />
    </div>
  );
}
