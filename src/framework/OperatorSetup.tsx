/*
  How to let the Kubescape operator scan custom frameworks: the Helm values that mount their
  framework files where Kubescape reads its artifacts.
*/
import { Icon } from '@iconify/react';
import { Alert, Box, IconButton, Tooltip } from '@mui/material';
import { useSnackbar } from 'notistack';
import { copyToClipboard } from '../common/clipboard';
import { frameworkFileKey, kubescapeArtifactsPath, operatorHelmValues } from './customFramework';

export function OperatorSetup(
  props: Readonly<{
    // the ConfigMaps whose framework files the operator should scan
    configMapNames: string[];
    // custom frameworks saved before the plugin wrote framework files
    withoutFrameworkFile?: string[];
  }>
) {
  const { configMapNames, withoutFrameworkFile = [] } = props;
  const { enqueueSnackbar } = useSnackbar();
  if (configMapNames.length === 0 && withoutFrameworkFile.length === 0) return null;

  const values = operatorHelmValues(configMapNames);
  const copy = () =>
    copyToClipboard(values).then(
      () => enqueueSnackbar('Helm values copied', { variant: 'success' }),
      (error: Error) => enqueueSnackbar(error.message, { variant: 'error' })
    );

  return (
    <Alert severity="info" sx={{ my: 2 }}>
      The operator scans a custom framework when its file <code>{frameworkFileKey}</code> is mounted
      in <code>{kubescapeArtifactsPath}</code> of the kubescape pod and the operator uses the
      artifacts of its image instead of downloading them. Add these values to those of the
      kubescape-operator Helm chart, together with any volumes you already set there. A mounted file
      does not follow changes of the ConfigMap: restart the kubescape deployment after saving a
      framework.
      {withoutFrameworkFile.length > 0 && (
        <Box sx={{ mt: 1 }}>
          Without a framework file, and so not scanned: {withoutFrameworkFile.join(', ')}. Open and
          save them to write it.
        </Box>
      )}
      {configMapNames.length > 0 && (
        <Box sx={{ position: 'relative', mt: 1 }}>
          <Tooltip title="Copy Helm values">
            <IconButton
              aria-label="Copy Helm values"
              size="small"
              onClick={copy}
              sx={{ position: 'absolute', top: 0, right: 0 }}
            >
              <Icon icon="mdi:content-copy" />
            </IconButton>
          </Tooltip>
          <Box component="pre" sx={{ m: 0, overflowX: 'auto', fontSize: '0.85em' }}>
            {values}
          </Box>
        </Box>
      )}
    </Alert>
  );
}
