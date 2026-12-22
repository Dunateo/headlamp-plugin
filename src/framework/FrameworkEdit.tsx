import { Icon } from '@iconify/react';
import { K8s } from '@kinvolk/headlamp-plugin/lib';
import { ApiError, post, put } from '@kinvolk/headlamp-plugin/lib/ApiProxy';
import { NameValueTable, SectionBox } from '@kinvolk/headlamp-plugin/lib/CommonComponents';
import { KubeConfigMap } from '@kinvolk/headlamp-plugin/lib/k8s/configMap';
import { getCluster } from '@kinvolk/headlamp-plugin/lib/Utils';
import {
  Box,
  Checkbox,
  FormControl,
  FormControlLabel,
  IconButton,
  InputLabel,
  Link,
  ListItemText,
  MenuItem,
  OutlinedInput,
  Select,
  SelectChangeEvent,
  Stack,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
  useTheme,
} from '@mui/material';
import { useSnackbar } from 'notistack';
import { useMemo, useRef, useState } from 'react';
import { ErrorContainer } from '../common/ErrorContainer';
import { ErrorMessage } from '../common/ErrorMessage';
import { saveToFile } from '../common/filedialog';
import { frameworkCheck, PermittedIconButton } from '../common/permissions';
import { StatusLabel, StatusLabelProps } from '../common/StatusLabel';
import { getURLSegments } from '../common/url';
import { complianceSeverity } from '../compliance/Compliance';
import { checkUniqueness, useKubescapeNamespace } from '../custom-objects/api-queries';
import { customObjectLabel } from '../model';
import { Control, defaultFrameworkNames, FrameWork, useRegoData } from '../rego';
import {
  buildFrameworkDocument,
  configMapDataBytes,
  frameworkConfigMapData,
  frameworkControlIDs,
  frameworkFileKey,
  maxConfigMapDataBytes,
  parseFrameworkDocument,
  readCustomFramework,
  resolveControls,
} from './customFramework';
import { OperatorSetup } from './OperatorSetup';

declare global {
  interface Window {
    showSaveFilePicker: any;
    showOpenFilePicker: any;
  }
}

export function FrameworkNew() {
  const { kubeScapeNamespace, error, loading } = useKubescapeNamespace();
  if (loading) return <></>;
  if (!kubeScapeNamespace)
    return <ErrorMessage error={new ApiError(error ?? 'Kubescape namespace not found')} />;

  return (
    <FrameworkEditor
      framework={{ name: '', controls: [] }}
      kubeScapeNamespace={kubeScapeNamespace}
    />
  );
}

export function FrameworkEdit() {
  const [configMapName] = getURLSegments(-1);
  const { kubeScapeNamespace, error, loading } = useKubescapeNamespace();
  if (loading) return <></>;
  if (!kubeScapeNamespace)
    return <ErrorMessage error={new ApiError(error ?? 'Kubescape namespace not found')} />;

  return (
    <FrameworkEditLoader configMapName={configMapName} kubeScapeNamespace={kubeScapeNamespace} />
  );
}

function FrameworkEditLoader(
  props: Readonly<{ configMapName: string; kubeScapeNamespace: string }>
) {
  const { configMapName, kubeScapeNamespace } = props;
  const [configMap] = K8s.ResourceClasses.ConfigMap.useGet(configMapName, kubeScapeNamespace);
  const { controls, loading: regoLoading } = useRegoData();

  if (configMap && !regoLoading) {
    const framework = readCustomFramework(configMap.jsonData, controls);
    return (
      <FrameworkEditor
        framework={framework}
        configMap={configMap?.jsonData}
        kubeScapeNamespace={kubeScapeNamespace}
      />
    );
  }

  return <></>;
}

function FrameworkEditor(
  props: Readonly<{ framework: FrameWork; configMap?: KubeConfigMap; kubeScapeNamespace: string }>
) {
  const { kubeScapeNamespace } = props;
  const [configMap, setConfigMap] = useState<KubeConfigMap | undefined>(props.configMap);
  const [framework, setFramework] = useState<FrameWork>(props.framework);
  const [frameworkControls, setFrameworkControls] = useState<Control[]>(props.framework.controls);
  // the controls of the framework file, which can be custom controls with their own rules
  const [describedControls, setDescribedControls] = useState<Control[]>(props.framework.controls);
  const { controls: bundledControls, frameworks: builtInFrameworks } = useRegoData();
  const builtInNames = useMemo(
    () => new Set(builtInFrameworks.map(builtIn => builtIn.name.toLowerCase())),
    [builtInFrameworks]
  );
  const { enqueueSnackbar } = useSnackbar();
  const [errorMessage, setErrorMessage] = useState<string>('');
  const importInput = useRef<HTMLInputElement>(null);

  const handleSave = async () => {
    if (!framework.name) {
      return setErrorMessage('Name must not be empty');
    }
    if (!/^[a-z0-9]([-a-z0-9 ]*[a-z0-9])?$/.test(framework.name.toLocaleLowerCase())) {
      return setErrorMessage(
        'Only lettters, numbers, spaces and dashes are allowed in the name (e.g. "Dev Framework")'
      );
    }
    if (!frameworkControls || frameworkControls.length === 0) {
      return setErrorMessage('Select one or more controls');
    }
    try {
      // Kubescape finds a framework by its name regardless of case, in its own frameworks and
      // the mounted ones, so a custom framework must not take the name of one of its own
      if (builtInNames.has(framework.name.toLowerCase())) {
        return setErrorMessage(
          `${framework.name} is the name of a framework of Kubescape. Please choose another name.`
        );
      }
      if (!(await checkUniqueness(framework.name, configMap?.metadata.uid, 'framework'))) {
        return setErrorMessage('Please provide a unique name for the framework.');
      }

      const document = await buildFrameworkDocument(framework, frameworkControls);
      const data = frameworkConfigMapData(framework, document);
      const size = configMapDataBytes(data);
      if (size > maxConfigMapDataBytes) {
        return setErrorMessage(
          `The framework takes ${Math.ceil(size / 1024)} KiB with its rules, more than the ` +
            `${maxConfigMapDataBytes / 1024} KiB a ConfigMap can hold. Select fewer controls.`
        );
      }
      function updateConfigMapData(configMap: KubeConfigMap) {
        configMap.data = data;
      }

      if (!configMap?.metadata.uid) {
        const randomSuffix = Math.random().toString(36).substring(2, 8);
        // The name passed the check above, so this only leaves lowercase letters, digits and
        // dashes. Label values are limited to 63 characters and must end alphanumeric.
        const kubernetesName = framework.name
          .toLocaleLowerCase()
          .replace(/\s+/g, '-')
          .substring(0, 63)
          .replace(/-+$/, '');

        const configMapNew: KubeConfigMap = {
          apiVersion: 'v1',
          kind: 'ConfigMap',
          metadata: {
            creationTimestamp: new Date().toISOString(),
            uid: '',
            name: `${kubernetesName}-framework-${randomSuffix}`,
            namespace: kubeScapeNamespace,
            labels: {
              [customObjectLabel]: 'framework',
              'app.kubernetes.io/name': kubernetesName,
              'app.kubernetes.io/managed-by': 'headlamp',
            },
          },
          data: {},
        };
        updateConfigMapData(configMapNew);
        const configMapUpdated = await post(
          `/api/v1/namespaces/${configMapNew.metadata.namespace}/configmaps`,
          configMapNew
        );
        setConfigMap(configMapUpdated);
      } else {
        updateConfigMapData(configMap);
        const configMapUpdated = await put(
          `/api/v1/namespaces/${configMap.metadata.namespace}/configmaps/${configMap.metadata.name}`,
          configMap
        );
        setConfigMap(configMapUpdated);
      }
      enqueueSnackbar(`${framework.name} saved successfully`, { variant: 'success' });
      setErrorMessage('');
    } catch (err: any) {
      setErrorMessage(`Failed to save ${framework.name}: ${err?.message ?? err}`);
    }
  };

  const handleDownload = async () => {
    try {
      const document = await buildFrameworkDocument(framework, frameworkControls);
      await saveToFile(
        JSON.stringify(document, null, 2),
        `${framework.name}.json`,
        enqueueSnackbar
      );
    } catch (error: any) {
      console.error('Error building the framework file:', error);
      enqueueSnackbar(`Unable to build the framework file: ${error?.message ?? error}`, {
        variant: 'error',
      });
    }
  };

  // Fills the form with a framework file of Kubescape. Its controls replace the selection, and
  // keep the rules of the file, so custom controls are saved with their own rego.
  const handleImport = async (file: File) => {
    try {
      const document = parseFrameworkDocument(await readText(file));
      const controls = resolveControls(
        frameworkControlIDs(document),
        document.controls,
        bundledControls
      );
      setFramework({ ...framework, name: document.name, description: document.description });
      setDescribedControls(controls);
      setFrameworkControls(controls);
      const bundledIDs = new Set(bundledControls.map(control => control.controlID));
      const custom = controls.filter(control => !bundledIDs.has(control.controlID)).length;
      enqueueSnackbar(
        `Imported ${controls.length} controls from ${file.name}` +
          (custom > 0 ? `, ${custom} of them not in the regolibrary` : '') +
          '. Save to write them to the cluster.',
        { variant: 'success' }
      );
      setErrorMessage('');
    } catch (error: any) {
      setErrorMessage(`Unable to import ${file.name}: ${error?.message ?? error}`);
    }
  };

  return (
    <SectionBox backLink>
      <Stack direction="row" sx={{ marginTop: '20px' }} spacing={0}>
        <Typography variant="h4" sx={{ marginRight: 4, fontWeight: 'bold' }}>
          Custom Framework
        </Typography>
        <PermittedIconButton
          check={
            configMap?.metadata.uid
              ? frameworkCheck('update', configMap.metadata.namespace, configMap.metadata.name)
              : frameworkCheck('create', kubeScapeNamespace)
          }
          title="Save policy as a Configmap in k8s cluster"
          size="medium"
          onClick={() => handleSave()}
        >
          <Icon icon="mdi:database" />
        </PermittedIconButton>
        <Tooltip title="Download custom framework file">
          <IconButton onClick={() => handleDownload()}>
            <Icon icon="mdi:file-download" />
          </IconButton>
        </Tooltip>
        <Tooltip title="Import a Kubescape framework file">
          <IconButton
            aria-label="Import a Kubescape framework file"
            onClick={() => importInput.current?.click()}
          >
            <Icon icon="mdi:file-upload" />
          </IconButton>
        </Tooltip>
        <input
          ref={importInput}
          type="file"
          accept=".json,application/json"
          hidden
          data-testid="framework-import"
          onChange={event => {
            const file = event.target.files?.[0];
            // a new choice of the same file fires the change again
            event.target.value = '';
            if (file) handleImport(file);
          }}
        />
      </Stack>
      {errorMessage && <ErrorContainer> {errorMessage} </ErrorContainer>}
      <NameValueTable
        rows={[
          {
            name: 'Name',
            value: (
              <TextField
                placeholder="Enter Framework Name"
                id="name"
                variant="outlined"
                value={framework.name}
                onChange={event => setFramework({ ...framework, name: event.target.value })}
              />
            ),
          },
          {
            name: 'Description',
            value: (
              <TextField
                placeholder="Enter Framework Description"
                id="description"
                fullWidth
                variant="outlined"
                value={framework?.description ?? ''}
                onChange={event => {
                  setFramework({ ...framework, description: event.target.value });
                }}
              />
            ),
          },
          {
            name: 'Management Cluster',
            value: getCluster(),
          },
        ]}
      />
      {configMap?.metadata.uid &&
        (configMap.data?.[frameworkFileKey] ? (
          <OperatorSetup configMapNames={[configMap.metadata.name]} />
        ) : (
          <OperatorSetup configMapNames={[]} withoutFrameworkFile={[framework.name]} />
        ))}
      <Controls
        frameworkControls={frameworkControls}
        setFrameworkControls={setFrameworkControls}
        describedControls={describedControls}
      />
    </SectionBox>
  );
}

function Controls(
  props: Readonly<{
    frameworkControls: Control[];
    setFrameworkControls: Function;
    // the controls of the framework file
    describedControls: Control[];
  }>
) {
  const { frameworkControls, setFrameworkControls, describedControls } = props;
  const { controls: bundledControls, frameworks } = useRegoData();
  const { controls, customIDs } = useMemo(
    () => editorControls(bundledControls, describedControls, frameworkControls),
    [bundledControls, describedControls, frameworkControls]
  );
  const [showSelectedControls, setShowSelectedControls] = useState(false);
  const [selectedFrameworkNames, setSelectedFrameworkNames] = useState(defaultFrameworkNames);
  const [sorting, setSorting] = useState({ column: 'controlID', direction: 'asc' });

  const theme = useTheme();

  const filteredControls = filterControls(
    controls,
    customIDs,
    frameworks,
    frameworkControls,
    showSelectedControls,
    selectedFrameworkNames,
    sorting
  );

  /**
   * Handles the selection or deselection of all controls.
   * @param event - The change event from the checkbox input.
   */
  const handleSelectAll = (event: React.ChangeEvent<HTMLInputElement>) => {
    if (event.target.checked) {
      setFrameworkControls(filteredControls);
    } else {
      setFrameworkControls([]);
    }
  };

  const handleCheckboxChange = (event: React.ChangeEvent<HTMLInputElement>, control: Control) => {
    if (event.target.checked) {
      setFrameworkControls([...frameworkControls, control]);
    } else {
      setFrameworkControls(frameworkControls.filter(c => c.controlID !== control.controlID));
    }
  };

  const handleFrameworkChange = (event: SelectChangeEvent<typeof selectedFrameworkNames>) => {
    const {
      target: { value },
    } = event;

    const values = typeof value === 'string' ? value.split(',') : value;

    if (values.includes('all')) {
      if (values.length >= frameworks.length) {
        setSelectedFrameworkNames([]);
      } else {
        setSelectedFrameworkNames(frameworks.map(f => f.name));
      }
    } else {
      setSelectedFrameworkNames(values);
    }
  };

  const handleSort = (field: string, direction: 'asc' | 'desc') => {
    setSorting({ column: field, direction });
  };

  return (
    <SectionBox title="Controls">
      <Stack direction="row" spacing={6} sx={{ marginBottom: '20px' }}>
        <FormControlLabel
          sx={{ minWidth: 160, marginRight: '120px' }}
          checked={showSelectedControls}
          control={<Switch color="primary" />}
          label={'Selected controls'}
          onChange={(event: any, checked: boolean) => {
            setShowSelectedControls(checked);
          }}
        />
        <FormControl variant="filled" sx={{ minWidth: 160 }} size="small">
          <InputLabel id="select-label">Frameworks</InputLabel>
          <Select
            labelId="select-label"
            id="simple-select"
            label="Frameworks"
            value={selectedFrameworkNames}
            multiple
            onChange={handleFrameworkChange}
            renderValue={() => ''}
            input={<OutlinedInput label="Frameworks" />}
          >
            <MenuItem key="all" value="all">
              <Checkbox checked={selectedFrameworkNames.length === frameworks.length} />
            </MenuItem>
            {frameworks.map(f => (
              <MenuItem key={f.name} value={f.name}>
                <Checkbox checked={selectedFrameworkNames.includes(f.name)} />
                <ListItemText primary={f.name} />
              </MenuItem>
            ))}
          </Select>
        </FormControl>
      </Stack>
      <Table sx={{ tableLayout: 'fixed', width: '100%' }}>
        <TableHead>
          <TableRow key="header">
            <TableCell
              height={10}
              sx={{
                width: `5%`,
                verticalAlign: 'middle',
                backgroundColor: theme.palette.background.default,
              }}
            >
              <Checkbox
                checked={filteredControls.length === frameworkControls.length}
                onChange={event => handleSelectAll(event)}
              />
            </TableCell>
            <HeaderCell title="ID" width="10%" field="controlID" onSort={handleSort} />
            <HeaderCell title="Control Name" field="name" onSort={handleSort} width="20%" />
            <HeaderCell title="Category" field="" width="15%" />
            <HeaderCell title="Frameworks" field="" width="20%" />
            <HeaderCell title="Severity" field="baseScore" onSort={handleSort} width="10%" />
          </TableRow>
        </TableHead>
        <TableBody>
          {filteredControls.map(control => (
            <TableRow key={control.controlID}>
              <TableCell>
                <Checkbox
                  checked={frameworkControls.some(c => c.controlID === control.controlID)}
                  onChange={event => handleCheckboxChange(event, control)}
                />
              </TableCell>
              <TableCell>
                {customIDs.has(control.controlID) ? (
                  control.controlID
                ) : (
                  <Link
                    target="_blank"
                    href={`https://kubescape.io/docs/controls/${control.controlID.toLowerCase()}`}
                  >
                    {control.controlID}
                  </Link>
                )}
              </TableCell>
              <TableCell>
                <Tooltip title={control.description ?? ''}>
                  <span>{control.name}</span>
                </Tooltip>
              </TableCell>
              <TableCell>{control.category?.subCategory?.name ?? control.category?.name}</TableCell>
              <TableCell>
                {customIDs.has(control.controlID)
                  ? `Custom (${control.rules?.length ?? 0} rules)`
                  : frameworks
                      .filter(f =>
                        f.controls.some((c: Control) => c.controlID === control.controlID)
                      )
                      .map(f => f.name)
                      .sort((a, b) => a.localeCompare(b))
                      .join(', ')}
              </TableCell>
              <TableCell>{severityLabel(control.baseScore)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </SectionBox>
  );
}

function HeaderCell(
  props: Readonly<{
    title: string;
    width: string;
    field: string;
    onSort?: (field: string, direction: 'asc' | 'desc') => void;
  }>
) {
  const { title, width, field, onSort } = props;
  const theme = useTheme();

  return (
    <TableCell
      sx={{
        width: `${width}`,
        verticalAlign: 'middle',
        backgroundColor: theme.palette.background.default,
        color: 'white',
        cursor: 'pointer',
      }}
    >
      {title}

      <IconButton
        sx={{ padding: 0 }}
        onClick={() => {
          onSort && onSort(field, 'desc');
        }}
      >
        {onSort && (
          <Box sx={{ fontSize: 16 }}>
            <Icon icon="mdi:arrow-down" />
          </Box>
        )}
      </IconButton>

      <IconButton
        sx={{ padding: 0, margin: '-4px' }}
        onClick={() => {
          onSort && onSort(field, 'asc');
        }}
      >
        {onSort && (
          <Box sx={{ fontSize: 16 }}>
            <Icon icon="mdi:arrow-up" />
          </Box>
        )}
      </IconButton>
    </TableCell>
  );
}

// File.text() is missing in older browsers
function readText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}

/**
 * The controls the editor offers: those of the regolibrary, where the framework file describes
 * them in its own way, and the custom controls of the file and of the framework, which are not
 * in the regolibrary.
 */
function editorControls(
  bundledControls: Control[],
  describedControls: Control[],
  frameworkControls: Control[]
): { controls: Control[]; customIDs: Set<string> } {
  const described = new Map(describedControls.map(control => [control.controlID, control]));
  const bundledIDs = new Set(bundledControls.map(control => control.controlID));
  const custom = new Map<string, Control>();
  for (const control of [...describedControls, ...frameworkControls]) {
    if (!bundledIDs.has(control.controlID) && !custom.has(control.controlID)) {
      custom.set(control.controlID, control);
    }
  }
  return {
    controls: [
      ...bundledControls.map(control =>
        described.has(control.controlID)
          ? { ...control, ...described.get(control.controlID) }
          : control
      ),
      ...custom.values(),
    ],
    customIDs: new Set(custom.keys()),
  };
}

function filterControls(
  controls: Control[],
  customIDs: Set<string>,
  frameworks: FrameWork[],
  frameworkControls: Control[],
  showSelectedControls: boolean,
  selectedFrameworkNames: string[],
  sorting: { column: string; direction: string }
) {
  const sortedControls = [...controls].sort((a, b) => a.controlID.localeCompare(b.controlID));
  let filteredControls = showSelectedControls ? frameworkControls : sortedControls;

  // custom controls are in none of the frameworks of the regolibrary, and always shown
  filteredControls = filteredControls.filter(
    control =>
      customIDs.has(control.controlID) ||
      frameworks.some(
        f =>
          selectedFrameworkNames?.includes(f.name) &&
          f.controls.some(c2 => c2.controlID === control.controlID)
      )
  );
  return filteredControls.sort((a, b) => {
    const aValue = (a as any)[sorting.column];
    const bValue = (b as any)[sorting.column];
    if (sorting.direction === 'asc') {
      return typeof aValue === 'string' ? aValue?.localeCompare(bValue) : aValue - bValue;
    } else {
      return typeof bValue === 'string' ? bValue?.localeCompare(aValue) : bValue - aValue;
    }
  });
}

function severityLabel(baseScore: number) {
  const severity = complianceSeverity(baseScore);
  let status: StatusLabelProps['status'] = '';

  if (severity === 'High' || severity === 'Critical') {
    status = 'error';
  }

  return <StatusLabel status={status}>{severity}</StatusLabel>;
}
