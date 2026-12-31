export function createTaskUI({ icon, escape, button }) {
  const routes = ['tasks', 'task-edit', 'task-preset', 'presets', 'task-review'];
  const storageNames = ['生产存储', '备份存储', '测试 MinIO', '本机文件'];
  const storageKey = 'bucketview.prototype.v03.task-library';
  const clone = value => JSON.parse(JSON.stringify(value));
  const defaults = () => ({ id: '', name: '媒体资源备份', operation: 'copy', executionNode: 'desktop', source: { storage: '生产存储', bucket: 'media-assets', path: '2026/' }, target: { storage: '备份存储', bucket: 'media-backup', path: '2026/' }, options: { transfers: 4, checkers: 8, bandwidth: 0, retries: 3, overwrite: 'changed', verification: 'metadata', include: '', exclude: '*.tmp;*.part' }, selection: { kind: 'prefix', files: [] } });
  const seeds = () => ({ tasks: [{ ...defaults(), id: 'task-demo-media' }, { ...defaults(), id: 'task-demo-catalog', name: '产品资料归档', source: { storage: '测试 MinIO', bucket: 'product-data', path: 'catalog/' }, target: { storage: '备份存储', bucket: 'media-backup', path: 'catalog/' } }], presets: [{ id: 'preset-demo-safe', name: '日常增量复制', includeLocations: false, options: { ...defaults().options }, operation: 'copy' }, { id: 'preset-demo-media', name: '媒体资源备份模板', includeLocations: true, source: defaults().source, target: defaults().target, executionNode: 'desktop', options: { ...defaults().options, bandwidth: 20 }, operation: 'copy' }] });
  function cleanDraft(input = {}) {
    const base = defaults();
    const text = (value, fallback, limit = 512) => typeof value === 'string' ? value.slice(0, limit) : fallback;
    const location = side => ({ storage: text(input[side]?.storage, base[side].storage, 80), bucket: text(input[side]?.bucket, base[side].bucket, 80), path: text(input[side]?.path, base[side].path) });
    const options = Object.fromEntries(Object.entries(base.options).map(([name, value]) => [name, typeof value === 'number' ? Number(input.options?.[name] ?? value) : text(input.options?.[name], value)]));
    return { id: text(input.id, '', 100), name: text(input.name, base.name, 80), operation: 'copy', executionNode: text(input.executionNode, 'desktop', 80), source: location('source'), target: location('target'), options, selection: { kind: input.selection?.kind === 'explicit' ? 'explicit' : 'prefix', files: Array.isArray(input.selection?.files) ? input.selection.files.filter(name=>typeof name === 'string').slice(0, 100).map(name=>name.slice(0, 512)) : [] } };
  }
  function loadLibrary() {
    if (typeof window === 'undefined') return seeds();
    try {
      const stored = JSON.parse(localStorage.getItem(storageKey));
      if (!stored || !Array.isArray(stored.tasks) || !Array.isArray(stored.presets)) return seeds();
      return { tasks: stored.tasks.slice(0, 100).map(cleanDraft), presets: stored.presets.slice(0, 100).map(item=>({ id: String(item.id || '').slice(0, 100), name: String(item.name || '未命名预设').slice(0, 80), operation: 'copy', includeLocations: item.includeLocations === true, options: cleanDraft(item).options, ...(item.includeLocations ? { source: cleanDraft(item).source, target: cleanDraft(item).target, executionNode: cleanDraft(item).executionNode } : {}) })) };
    } catch { return seeds(); }
  }
  function persist(state) {
    try { localStorage.setItem(storageKey, JSON.stringify(state.taskLibrary)); return true; }
    catch { return false; }
  }
  const id = prefix => prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
  const describe = location => location.storage + ' / ' + (location.storage === '本机文件' ? location.path : location.bucket + ' / ' + location.path);
  const input = (label, name, value, type = 'text', attributes = '') => '<label class="task-field"><span>' + label + '</span><input type="' + type + '" data-task-field="' + name + '" aria-label="' + label + '" value="' + escape(value) + '" ' + attributes + '></label>';
  function select(label, name, value, options) {
    const choices = options.map(option=>typeof option === 'string' ? { value: option, label: option } : option);
    if (!choices.some(option=>option.value === value)) choices.unshift({ value, label: '失效引用 · ' + value });
    return '<label class="task-field"><span>' + label + '</span><select aria-label="' + label + '" data-task-field="' + name + '">' + choices.map(option=>'<option value="' + escape(option.value) + '"' + (option.value === value ? ' selected' : '') + (option.disabled ? ' disabled' : '') + '>' + escape(option.label) + '</option>').join('') + '</select></label>';
  }
  const overwriteLabel = value => ({ changed: '差异时覆盖', skip: '跳过已有文件', replace: '覆盖所有同名文件' }[value] || '未知策略');
  function errors(state) {
    const draft = state.taskDraft, problems = [];
    if (!draft.name.trim()) problems.push('请填写任务名称。');
    if (draft.executionNode !== 'desktop') problems.push('当前演示只配置了本机桌面执行节点。');
    for (const side of ['source', 'target']) {
      const location = draft[side], label = side === 'source' ? '源' : '目标';
      if (!storageNames.includes(location.storage)) problems.push(label + '存储引用已失效，请重新选择。');
      if (location.storage !== '本机文件' && !location.bucket.trim()) problems.push('请填写' + label + ' Bucket。');
      if (!location.path.trim()) problems.push('请填写' + label + '路径；Bucket 根请明确输入 /。');
      if (location.path.replaceAll('\\', '/').split('/').includes('..')) problems.push(label + '路径不能包含 .. 跳转。');
      if (location.storage === '本机文件' && !/^[A-Za-z]:[\\/]/.test(location.path)) problems.push(label + '本机目录必须使用明确的 Windows 绝对路径。');
    }
    if (draft.source.storage === '本机文件' && draft.target.storage === '本机文件') problems.push('本轮支持 S3 ↔ S3 和 S3 ↔ 本机文件，不支持本机到本机复制。');
    const normalize = location => location.storage === '本机文件' ? location.path.replaceAll('\\', '/').replace(/\/+$/g, '').toLowerCase() : location.path.replace(/\/+$/g, '');
    if (draft.source.storage === draft.target.storage && draft.source.bucket === draft.target.bucket) {
      const source = normalize(draft.source), target = normalize(draft.target);
      if (source === target || !source || target.startsWith(source + '/')) problems.push('源与目标不能相同，目标也不能位于源目录内部。');
    }
    for (const [name, minimum, maximum, label] of [['transfers', 1, 64, '并发传输数'], ['checkers', 1, 128, '并发检查数'], ['retries', 0, 10, '失败重试次数']]) {
      if (draft.options[name] === '' || !Number.isInteger(Number(draft.options[name])) || Number(draft.options[name]) < minimum || Number(draft.options[name]) > maximum) problems.push(label + '必须为 ' + minimum + '–' + maximum + ' 的整数。');
    }
    if (draft.options.bandwidth === '' || !Number.isFinite(Number(draft.options.bandwidth)) || Number(draft.options.bandwidth) < 0 || Number(draft.options.bandwidth) > 100000) problems.push('带宽上限必须为 0–100000 MiB/s，0 表示不限速。');
    if (!['changed', 'skip', 'replace'].includes(draft.options.overwrite)) problems.push('请选择有效的同名文件策略。');
    if (!['metadata', 'checksum'].includes(draft.options.verification)) problems.push('请选择有效的校验策略。');
    if (state.scopeNeedsReview) problems.push('源位置或预设已变化，请重新选择文件或明确确认目录范围。');
    if (draft.selection.kind === 'explicit' && !draft.selection.files.length) problems.push('请选择至少一个明确文件。');
    return problems;
  }
  function initialState(key) {
    return { taskLibrary: loadLibrary(), taskDraft: defaults(), taskErrors: [], taskSearch: '', taskAdvanced: false, presetName: '媒体资源备份模板', presetIncludeLocations: true, scopeNeedsReview: false, taskReview: key === 'task-review' ? defaults() : null, taskConfirmed: false, taskOrigin: 'tasks' };
  }
  function locationCard(state, side) {
    const label = side === 'source' ? '源' : '目标', location = state.taskDraft[side];
    return '<section class="location-card"><h3><span class="location-letter">' + (side === 'source' ? 'A' : 'B') + '</span>' + label + '位置</h3>' + select(label + '存储', side + '.storage', location.storage, storageNames) + (location.storage === '本机文件' ? '<p class="task-help">本机目录属于所选执行节点，不代表远程服务器路径。</p>' : input(label + ' Bucket', side + '.bucket', location.bucket)) + input(label + (location.storage === '本机文件' ? '目录路径' : '前缀路径'), side + '.path', location.path) + '</section>';
  }
  function title(titleText, subtitle, actions = '') {
    return '<header class="task-heading"><div><h2>' + titleText + '</h2><p>' + subtitle + '</p></div><span class="spacer"></span>' + actions + '</header>';
  }
  function libraryTabs(state) {
    return '<nav class="task-library-tabs">' + button('任务列表', 'tasks', 'log', state.key === 'tasks' ? 'soft' : '') + button('预设模板', 'presets', 'folder', state.key === 'presets' ? 'soft' : '') + '</nav>';
  }
  function taskList(state) {
    const tasks = state.taskLibrary.tasks.filter(task=>(task.name + describe(task.source) + describe(task.target)).toLowerCase().includes(state.taskSearch.toLowerCase()));
    return title('任务管理器', '管理可复用的任务配置；每次运行单独预演、确认和记录。', button('新建任务', 'task-new', 'plus', 'primary')) + libraryTabs(state) + '<div class="task-list-toolbar"><label class="search">' + icon('search') + '<input aria-label="搜索任务" data-task-search value="' + escape(state.taskSearch) + '" placeholder="搜索任务名称、源或目标"></label><span class="muted">' + tasks.length + ' 个任务 · 保存配置不会启动传输</span></div><div class="task-table-wrap"><table class="task-table"><thead><tr><th>任务名称</th><th>源 / 目标</th><th>传输参数</th><th>操作</th></tr></thead><tbody>' + tasks.map(task=>'<tr><td><strong>' + escape(task.name) + '</strong><p class="muted">复制 · 本机桌面</p></td><td><p class="task-location-text">' + escape(describe(task.source)) + '</p><p class="task-location-text muted">' + icon('right') + escape(describe(task.target)) + '</p></td><td><p>并发 ' + escape(task.options.transfers) + ' · ' + (task.options.bandwidth ? escape(task.options.bandwidth) + ' MiB/s' : '不限速') + '</p><p class="muted">' + overwriteLabel(task.options.overwrite) + '</p></td><td><div class="task-row-actions"><button class="btn" data-action="task-open" data-value="' + escape(task.id) + '">编辑</button><button class="btn soft" data-action="task-preview-saved" data-value="' + escape(task.id) + '">预演运行</button><button class="text-button" data-action="task-history" data-value="' + escape(task.id) + '">运行历史</button></div></td></tr>').join('') + (!tasks.length ? '<tr><td colspan="4" class="task-empty">暂无匹配任务，请新建或从预设创建。</td></tr>' : '') + '</tbody></table></div><div class="task-bottom-note">' + icon('info') + '任务定义、预设和运行记录分开管理。原有上传 / 下载仍可从传输列表查看。</div>';
  }
  function editor(state) {
    const draft = state.taskDraft;
    return title(draft.id ? '编辑传输任务' : '新建传输任务', '选择位置 → 配置参数 → 保存任务或存为预设 → 预演运行', button('返回任务列表', 'tasks', 'left')) + '<div class="task-editor-scroll">' + (state.taskErrors.length ? '<div class="task-errors" role="alert">' + state.taskErrors.map(error=>'<p>' + escape(error) + '</p>').join('') + '</div>' : '') + '<div class="task-basics">' + input('任务名称', 'name', draft.name, 'text', 'maxlength="80"') + select('操作类型', 'operation', 'copy', [{ value: 'copy', label: '复制 · 不删除目标文件' }, { value: 'sync', label: '同步 · 安全门禁通过后开放', disabled: true }]) + select('执行节点', 'executionNode', draft.executionNode, [{ value: 'desktop', label: '本机桌面' }, { value: 'remote', label: '远程节点 · 本原型未接入', disabled: true }]) + '</div><div class="task-location-grid">' + locationCard(state, 'source') + '<div class="location-direction">' + icon('right') + '</div>' + locationCard(state, 'target') + '</div><div class="task-scope"><span>' + icon('folder') + '复制范围：<strong>' + (draft.selection.kind === 'explicit' ? '明确选择的 ' + draft.selection.files.length + ' 个文件' : '所选目录及其子目录') + '</strong></span>' + (draft.selection.kind === 'explicit' ? '<span class="muted">' + escape(draft.selection.files.join('、')) + '</span>' : '<span class="muted">实际枚举结果需以提交前预演为准</span>') + (state.scopeNeedsReview ? button('确认改为整个目录', 'task-scope-confirm', '', 'soft') : '') + '</div><section class="task-parameters"><div class="section-heading"><h3>传输参数</h3><button class="text-button" data-action="task-advanced">' + (state.taskAdvanced ? '收起过滤规则' : '展开过滤规则') + '</button></div><div class="task-option-grid">' + input('并发传输数', 'options.transfers', draft.options.transfers, 'number', 'min="1" max="64" step="1"') + input('并发检查数', 'options.checkers', draft.options.checkers, 'number', 'min="1" max="128" step="1"') + input('带宽上限 · MiB/s（0 不限速）', 'options.bandwidth', draft.options.bandwidth, 'number', 'min="0" max="100000" step="0.5"') + input('失败重试次数', 'options.retries', draft.options.retries, 'number', 'min="0" max="10" step="1"') + select('同名文件策略', 'options.overwrite', draft.options.overwrite, [{ value: 'changed', label: '大小或时间不同则覆盖' }, { value: 'skip', label: '跳过已有文件' }, { value: 'replace', label: '覆盖所有同名文件' }]) + select('传后校验', 'options.verification', draft.options.verification, [{ value: 'metadata', label: '基本元信息核对' }, { value: 'checksum', label: '内容校验 · 需验证后端能力' }]) + '</div>' + (state.taskAdvanced ? '<div class="task-filter-grid">' + input('包含规则（; 分隔，空表示全部）', 'options.include', draft.options.include) + input('排除规则（; 分隔）', 'options.exclude', draft.options.exclude) + '</div>' : '<p class="task-help">默认排除 ' + escape(draft.options.exclude || '无') + '。过滤规则按需展开，不接受任意命令行参数。</p>') + '</section></div><footer class="task-editor-footer"><span class="muted">保存仅保留配置；不会启动复制</span><span class="spacer"></span>' + button('存为预设', 'task-preset', 'folder') + button('保存任务', 'task-save') + button('预演任务', 'task-preview', 'right', 'primary') + '</footer>';
  }
  function presets(state) {
    return title('预设模板', '复用传输策略，可选保存位置引用；不保存密钥或执行批准。', button('新建任务', 'task-new', 'plus', 'primary')) + libraryTabs(state) + '<div class="preset-grid">' + state.taskLibrary.presets.map(preset=>'<article class="preset-card"><div class="preset-card-title">' + icon('folder') + '<h3>' + escape(preset.name) + '</h3></div><span class="subtle-tag">' + (preset.includeLocations ? '位置 + 传输参数' : '仅传输参数') + '</span><dl><dt>传输并发</dt><dd>' + escape(preset.options.transfers) + ' 个</dd><dt>带宽上限</dt><dd>' + (preset.options.bandwidth ? escape(preset.options.bandwidth) + ' MiB/s' : '不限速') + '</dd><dt>同名策略</dt><dd>' + overwriteLabel(preset.options.overwrite) + '</dd></dl>' + (preset.includeLocations ? '<p class="preset-locations">' + escape(describe(preset.source)) + '<br>→ ' + escape(describe(preset.target)) + '</p>' : '<p class="preset-locations muted">使用后重新选择源与目标存储。</p>') + '<button class="btn soft" data-action="preset-use" data-value="' + escape(preset.id) + '">使用模板创建任务</button></article>').join('') + '</div><div class="task-bottom-note">' + icon('lock') + '每次套用都生成独立草稿，重新核对连接、范围与参数；不会直接启动任务。</div>';
  }
  function review(state) {
    const draft = state.taskReview || state.taskDraft;
    return title('任务预演与确认', '固定演示计划 · 未扫描真实存储，未创建真实执行请求。', button('返回调整', 'task-edit', 'left')) + '<div class="task-review-scroll"><div class="task-review-locations"><div><span>源位置</span><strong>' + escape(describe(draft.source)) + '</strong></div>' + icon('right') + '<div><span>目标位置</span><strong>' + escape(describe(draft.target)) + '</strong></div></div><div class="task-review-meta"><span>执行：本机桌面</span><span>并发：' + escape(draft.options.transfers) + '</span><span>带宽：' + (draft.options.bandwidth ? escape(draft.options.bandwidth) + ' MiB/s' : '不限速') + '</span><span>策略：' + overwriteLabel(draft.options.overwrite) + '</span></div><div class="task-review-scope"><h3>范围与参数</h3><p>' + (draft.selection.kind === 'explicit' ? '仅勾选的 ' + draft.selection.files.length + ' 个文件：' + escape(draft.selection.files.join('、')) : '所选目录及其子目录；执行前由服务按范围枚举。') + '</p><p class="muted">包含：' + escape(draft.options.include || '全部') + '　排除：' + escape(draft.options.exclude || '无') + '　重试：' + escape(draft.options.retries) + '　检查并发：' + escape(draft.options.checkers) + '　校验：' + (draft.options.verification === 'checksum' ? '请求内容校验（提交前验证能力）' : '基本元信息核对') + '</p></div><div class="task-preview-example"><h3>操作计划示例</h3><p class="muted">以下只说明展示形式，不代表当前路径或参数的真实扫描结果。</p><div><span>' + icon('file') + 'example-new.png</span><span>新增 · 示例</span></div><div><span>' + icon('file') + 'example-existing.zip</span><span>' + (draft.options.overwrite === 'skip' ? '跳过 · 示例' : '同名覆盖 · 示例') + '</span></div></div><div class="notice warning">' + icon('info') + '<span>复制不删除目标文件。同名覆盖可能改变已有内容；预演不锁定远端。位置、参数或连接修订变化后，必须重新预演和确认。</span></div><label class="acknowledge"><input type="checkbox" aria-label="确认任务方向范围和覆盖策略" data-task-confirm' + (state.taskConfirmed ? ' checked' : '') + '>我已核对源、目标、执行节点、复制范围和覆盖策略</label></div><footer class="task-editor-footer"><span class="muted">仅演示运行交互，不访问真实存储</span><span class="spacer"></span>' + button('返回调整', 'task-edit') + button('确认开始 · 演示', 'task-run', 'right', 'primary', !state.taskConfirmed) + '</footer>';
  }
  function render(state, tabs) {
    return '<main class="file-workspace task-workspace">' + tabs + (state.key === 'tasks' ? taskList(state) : state.key === 'presets' ? presets(state) : state.key === 'task-review' ? review(state) : editor(state)) + '</main>';
  }
  function overlay(state) {
    if (state.key !== 'task-preset') return '';
    return '<div class="preset-overlay" role="dialog" aria-modal="true" aria-label="保存预设模板"><section class="preset-dialog"><header><h2>保存为预设模板</h2><button class="btn icon-btn" data-action="task-edit" aria-label="关闭预设弹窗">' + icon('close') + '</button></header><p class="muted">保存一份可复用配置，不会启动任务。</p>' + input('预设名称', 'presetName', state.presetName, 'text', 'maxlength="80"') + '<label class="preset-location-check"><input type="checkbox" aria-label="同时保存源目标位置引用" data-preset-locations' + (state.presetIncludeLocations ? ' checked' : '') + '>同时保存源 / 目标存储引用、路径与执行节点</label><div class="notice">' + icon('lock') + '<span>不保存访问密钥、签名链接、当前文件勾选、预演结果或执行批准。套用后必须重新核对范围。</span></div>' + (state.presetError ? '<p class="warning-text" role="alert">' + escape(state.presetError) + '</p>' : '') + '<footer>' + button('取消', 'task-edit') + button('保存预设', 'preset-save', '', 'primary') + '</footer></section></div>';
  }
  function action(actionName, value, state, context) {
    const { navigate, draw, notify } = context;
    if (!routes.includes(actionName) && !actionName.startsWith('task-') && !actionName.startsWith('preset-')) return false;
    const validate = () => { state.taskErrors = errors(state); if (state.taskErrors.length) draw(); return !state.taskErrors.length; };
    const beginPreview = () => { if (validate()) { state.taskReview = clone(state.taskDraft); state.taskConfirmed = false; navigate('task-review'); } };
    if (actionName === 'tasks' || actionName === 'presets') navigate(actionName);
    else if (actionName === 'task-new' || actionName === 'task-from-browser') {
      state.taskDraft = defaults(); state.taskErrors = []; state.scopeNeedsReview = false;
      if (actionName === 'task-from-browser') {
        state.taskDraft.source = { storage: state.tab || '生产存储', bucket: 'media-assets', path: '2026/' + (state.folder ? state.folder + '/' : '') };
        state.taskDraft.target = { storage: state.target, bucket: 'media-backup', path: '2026/' + (state.targetFolder ? state.targetFolder + '/' : '') };
        if (state.selected.size) state.taskDraft.selection = { kind: 'explicit', files: [...state.selected] };
      }
      navigate('task-edit');
    } else if (actionName === 'task-open' || actionName === 'task-preview-saved') {
      const task = state.taskLibrary.tasks.find(task=>task.id === value);
      if (!task) { notify('任务不存在，请刷新列表。'); return true; }
      state.taskDraft = cleanDraft(task); state.taskErrors = []; state.scopeNeedsReview = false;
      if (actionName === 'task-preview-saved') beginPreview(); else navigate('task-edit');
    } else if (actionName === 'task-edit') { state.taskConfirmed = false; navigate('task-edit'); }
    else if (actionName === 'task-advanced') { state.taskAdvanced = !state.taskAdvanced; draw(); }
    else if (actionName === 'task-scope-confirm') { state.taskDraft.selection = { kind: 'prefix', files: [] }; state.scopeNeedsReview = false; state.taskErrors = []; state.taskReview = null; state.taskConfirmed = false; draw(); }
    else if (actionName === 'task-save') {
      if (validate()) {
        const task = cleanDraft(state.taskDraft); task.id ||= id('task');
        const index = state.taskLibrary.tasks.findIndex(item=>item.id === task.id);
        if (index < 0) state.taskLibrary.tasks.push(task); else state.taskLibrary.tasks[index] = task;
        state.taskDraft.id = task.id; const stored = persist(state); navigate('tasks'); notify(stored ? '任务配置已保存到原型本地数据，未启动传输。' : '浏览器禁止保存：配置仅保留在当前会话，未启动传输。');
      }
    } else if (actionName === 'task-preset') { state.presetError = ''; state.presetName = state.taskDraft.name.trim() + '模板'; navigate('task-preset'); }
    else if (actionName === 'preset-save') {
      if (!state.presetName.trim()) { state.presetError = '请填写预设名称。'; draw(); return true; }
      if (state.taskLibrary.presets.some(preset=>preset.name === state.presetName.trim())) { state.presetError = '预设名称已存在，请使用另一个名称。'; draw(); return true; }
      const problems = errors({ ...state, scopeNeedsReview: false });
      const parameterErrors = problems.filter(problem=>/并发|带宽|重试|策略/.test(problem));
      if (parameterErrors.length || (state.presetIncludeLocations && problems.length)) { state.presetError = (state.presetIncludeLocations ? problems : parameterErrors).join(' '); draw(); return true; }
      const draft = cleanDraft(state.taskDraft);
      const preset = { id: id('preset'), name: state.presetName.trim(), includeLocations: state.presetIncludeLocations, operation: 'copy', options: clone(draft.options), ...(state.presetIncludeLocations ? { source: clone(draft.source), target: clone(draft.target), executionNode: draft.executionNode } : {}) };
      state.taskLibrary.presets.push(preset); const stored = persist(state); navigate('presets'); notify(stored ? '预设已保存。只保留配置，不含密钥与执行批准。' : '浏览器禁止保存：预设仅保留在当前会话。');
    } else if (actionName === 'preset-use') {
      const preset = state.taskLibrary.presets.find(preset=>preset.id === value);
      if (!preset) { notify('预设不存在，请刷新列表。'); return true; }
      state.taskDraft = defaults(); state.taskDraft.name = preset.name + ' · 新任务'; state.taskDraft.options = clone(preset.options);
      if (preset.includeLocations) { state.taskDraft.source = clone(preset.source); state.taskDraft.target = clone(preset.target); state.taskDraft.executionNode = preset.executionNode; }
      else { state.taskDraft.source = { storage: '', bucket: '', path: '' }; state.taskDraft.target = { storage: '', bucket: '', path: '' }; }
      state.scopeNeedsReview = true; state.taskReview = null; state.taskConfirmed = false; state.taskErrors = []; navigate('task-edit'); notify('已创建独立草稿。请重新选择或核对位置，并明确确认目录范围。');
    } else if (actionName === 'task-preview') beginPreview();
    else if (actionName === 'task-run') {
      if (!state.taskConfirmed || !state.taskReview || JSON.stringify(state.taskReview) !== JSON.stringify(state.taskDraft)) { notify('配置已变化或尚未确认，请重新预演。'); return true; }
      state.runSource = describe(state.taskReview.source); state.runTarget = describe(state.taskReview.target); state.runTaskName = state.taskReview.name; state.runTaskOptions = clone(state.taskReview.options); state.submitted = true; state.overlayReturn = 'tasks'; navigate('transfers'); notify('已展示模拟运行，未向真实存储提交请求。');
    } else if (actionName === 'task-history') notify('运行历史沿用独立运行记录入口；示例任务尚无真实运行，保存配置不会生成历史。');
    return true;
  }
  function inputEvent(control, state) {
    if (control.hasAttribute('data-task-confirm')) { state.taskConfirmed = control.checked; return 'draw'; }
    if (control.hasAttribute('data-preset-locations')) { state.presetIncludeLocations = control.checked; return 'handled'; }
    if (control.hasAttribute('data-task-search')) { state.taskSearch = control.value; return 'search'; }
    const field = control.dataset.taskField;
    if (!field) return false;
    if (field === 'presetName') { state.presetName = control.value; return 'handled'; }
    const parts = field.split('.');
    if (parts.length === 2 && ['source', 'target', 'options'].includes(parts[0]) && Object.hasOwn(state.taskDraft[parts[0]], parts[1])) {
      const oldValue = state.taskDraft[parts[0]][parts[1]];
      state.taskDraft[parts[0]][parts[1]] = control.type === 'number' ? (control.value === '' ? '' : Number(control.value)) : control.value;
      if (parts[0] === 'source' && oldValue !== control.value && state.taskDraft.selection.kind === 'explicit') state.scopeNeedsReview = true;
      if (parts[1] === 'storage') {
        state.taskDraft[parts[0]].bucket = control.value === '本机文件' ? '' : parts[0] === 'source' ? 'media-assets' : 'media-backup';
        state.taskDraft[parts[0]].path = control.value === '本机文件' ? 'C:/Users/demo/Media/' : '2026/';
      }
    } else if (['name', 'executionNode', 'operation'].includes(field)) state.taskDraft[field] = control.value;
    state.taskReview = null; state.taskConfirmed = false;
    return control.tagName === 'SELECT' ? 'draw' : 'handled';
  }
  return { routes, initialState, render, overlay, action, inputEvent };
}
