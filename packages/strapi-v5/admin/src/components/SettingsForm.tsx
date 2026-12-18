import { useState } from 'react';
import { useIntl } from 'react-intl';
import {
  Box,
  Button,
  Field,
  Flex,
  NumberInput,
  SingleSelect,
  SingleSelectOption,
  Toggle,
  TextInput,
  Typography,
} from '@strapi/design-system';
import { getTranslation } from '../pluginId';

export type MetadataMode = 'strip' | 'keep-icc';

export interface EditableSettings {
  convertOnUpload: boolean;
  quality: number;
  lossless: boolean;
  excludedFolders: Array<string | number>;
  keepIfLarger: boolean;
  metadata: MetadataMode;
  maxWidth: number | null;
  maxHeight: number | null;
}

export interface SettingsView {
  settings: EditableSettings;
  defaults: EditableSettings;
  /** Keys whose value comes from the plugin store instead of config. */
  overridden: string[];
}

interface Props {
  view: SettingsView;
  onSave(values: EditableSettings): Promise<void>;
  onReset(): Promise<void>;
}

const parseFolders = (text: string): Array<string | number> =>
  text
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (/^\d+$/.test(s) ? Number(s) : s));

export function SettingsForm({ view, onSave, onReset }: Props) {
  const { formatMessage } = useIntl();
  const t = (id: string) => formatMessage({ id: getTranslation(id) });
  const [convertOnUpload, setConvert] = useState(view.settings.convertOnUpload);
  const [quality, setQuality] = useState<number | undefined>(view.settings.quality);
  const [lossless, setLossless] = useState(view.settings.lossless);
  const [folders, setFolders] = useState(view.settings.excludedFolders.join(', '));
  const [keepIfLarger, setKeep] = useState(view.settings.keepIfLarger);
  const [metadata, setMetadata] = useState<MetadataMode>(view.settings.metadata);
  const [maxWidth, setMaxWidth] = useState<number | undefined>(view.settings.maxWidth ?? undefined);
  const [maxHeight, setMaxHeight] = useState<number | undefined>(view.settings.maxHeight ?? undefined);
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void run(() =>
          onSave({
            convertOnUpload,
            quality: quality ?? view.defaults.quality,
            lossless,
            excludedFolders: parseFolders(folders),
            keepIfLarger,
            metadata,
            maxWidth: maxWidth ?? null,
            maxHeight: maxHeight ?? null,
          }),
        );
      }}
    >
      <Flex direction="column" alignItems="stretch" gap={6}>
        <Field.Root name="convertOnUpload" hint={t('settings.convertOnUpload.hint')}>
          <Field.Label>{t('settings.convertOnUpload')}</Field.Label>
          <Toggle checked={convertOnUpload} onChange={(e: any) => setConvert(e.target.checked)} />
          <Field.Hint />
        </Field.Root>

        <Field.Root name="quality" hint={t('settings.quality.hint')}>
          <Field.Label>{t('settings.quality')}</Field.Label>
          <NumberInput value={quality} onValueChange={setQuality} />
          <Field.Hint />
        </Field.Root>

        <Field.Root name="lossless" hint={t('settings.lossless.hint')}>
          <Field.Label>{t('settings.lossless')}</Field.Label>
          <Toggle checked={lossless} onChange={(e: any) => setLossless(e.target.checked)} />
          <Field.Hint />
        </Field.Root>

        <Field.Root name="excludedFolders" hint={t('settings.excludedFolders.hint')}>
          <Field.Label>{t('settings.excludedFolders')}</Field.Label>
          <TextInput value={folders} onChange={(e: any) => setFolders(e.target.value)} />
          <Field.Hint />
        </Field.Root>

        <Field.Root name="keepIfLarger" hint={t('settings.keepIfLarger.hint')}>
          <Field.Label>{t('settings.keepIfLarger')}</Field.Label>
          <Toggle checked={keepIfLarger} onChange={(e: any) => setKeep(e.target.checked)} />
          <Field.Hint />
        </Field.Root>

        <Field.Root name="metadata" hint={t('settings.metadata.hint')}>
          <Field.Label>{t('settings.metadata')}</Field.Label>
          <SingleSelect value={metadata} onChange={(v: string | number) => setMetadata(String(v) as MetadataMode)}>
            <SingleSelectOption value="strip">{t('settings.metadata.strip')}</SingleSelectOption>
            <SingleSelectOption value="keep-icc">{t('settings.metadata.keepIcc')}</SingleSelectOption>
          </SingleSelect>
          <Field.Hint />
        </Field.Root>

        <Flex direction="column" alignItems="stretch" gap={2}>
          <Flex gap={4}>
            <Box flex="1">
              <Field.Root name="maxWidth">
                <Field.Label>{t('settings.maxWidth')}</Field.Label>
                <NumberInput value={maxWidth} onValueChange={setMaxWidth} />
              </Field.Root>
            </Box>
            <Box flex="1">
              <Field.Root name="maxHeight">
                <Field.Label>{t('settings.maxHeight')}</Field.Label>
                <NumberInput value={maxHeight} onValueChange={setMaxHeight} />
              </Field.Root>
            </Box>
          </Flex>
          <Typography variant="pi" textColor="neutral600">
            {t('settings.maxDimensions.hint')}
          </Typography>
        </Flex>

        <Box>
          <Flex gap={2}>
            <Button type="submit" loading={busy}>
              {t('settings.save')}
            </Button>
            {view.overridden.length > 0 && (
              <Button type="button" variant="tertiary" disabled={busy} onClick={() => void run(onReset)}>
                {t('settings.reset')}
              </Button>
            )}
          </Flex>
        </Box>
      </Flex>
    </form>
  );
}
