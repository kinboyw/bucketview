<template>
  <div ref="tableWrapperRef" class="table-wrapper" @contextmenu="onBlankContextMenu">
    <a-spin :spinning="loading">
      <template #indicator>
        <div class="content-custom-loader">
          <div class="content-loader-ring"></div>
          <div class="content-loader-ring"></div>
          <div class="content-loader-ring"></div>
          <div class="content-loader-text">Loading...</div>
        </div>
      </template>
      <div class="table-content" :class="{ 'table-content-hidden': loading }">
        <a-table
          :columns="tableColumns"
          :data-source="visibleSource"
          :rowKey="fileEntryKey"
          :components="tableComponents"
          :pagination="false"
          :locale="tableLocale"
          :scroll="{ x: compact ? (browseOnly ? 460 : 580) : undefined, y: tableScrollHeight }"
          :row-selection="tableRowSelection"
          :customRow="customTableRow"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.dataIndex === 'name'">
              <a
                v-if="record.type === 'directory'"
                class="file-name file-name-directory"
                @mouseenter="(e: MouseEvent) => onNavHover(record as ObjectInfo, e)"
                @mouseleave="(e: MouseEvent) => onNavLeave(e)"
              >
                <FolderOutlined class="file-icon folder-icon" />
                <span>{{ record.name }}</span>
                <span
                  v-if="isVirtualBucketList && bucketMountInfoMap[record.objectName]"
                  :class="['bucket-mount-tag', {
                    'bucket-mount-tag-mounted': bucketMountInfoMap[record.objectName].mounted,
                    'bucket-mount-tag-loading': bucketMountInfoMap[record.objectName].loading,
                  }]"
                  :title="bucketMountInfoMap[record.objectName].mounted
                    ? '已挂载'
                    : bucketMountInfoMap[record.objectName].loading
                      ? '操作中'
                      : '未挂载'"
                >{{ bucketMountInfoMap[record.objectName].mountPoint }}</span>
              </a>
              <span v-else class="file-name">
                <component :is="getFileIcon(record.name)" class="file-icon" />
                <span>{{ record.name }}</span>
              </span>
            </template>
            <template v-if="column.dataIndex === 'action'">
              <span class="action-column">
                <template v-if="record.type === 'directory'">
                  <CloudUploadOutlined
                    v-if="!isVirtualBucketList"
                    style="margin-right: 8px"
                    title="上传到此目录"
                    @click="onUploadToDirectory(record as ObjectInfo)"
                  />
                  <DownloadOutlined
                    v-if="!isVirtualBucketList"
                    style="margin-right: 8px"
                    @click="onDownload(record as ObjectInfo)"
                  />
                </template>
                <template v-else>
                  <EyeOutlined style="margin-right: 8px" @click="onPreview(record as ObjectInfo)" />
                  <DownloadOutlined style="margin-right: 8px" @click="onDownload(record as ObjectInfo)" />
                  <ShareAltOutlined style="margin-right: 8px" @click="onSign((record as ObjectInfo).objectName)" />
                </template>
                <DeleteOutlined @click="onDelete([(record as ObjectInfo).objectName])" />
              </span>
            </template>
          </template>
        </a-table>
      </div>
    </a-spin>

    <div ref="customPaginationRef" class="custom-pagination">
      <div class="status-bar">
        <span class="status-item">{{ searchKeyword ? '当前缓存的匹配项' : '当前缓存' }}</span>
        <span class="status-item"><FolderOutlined /> {{ directoryCount }} 个目录</span>
        <span class="status-item"><FileOutlined /> {{ fileCount }} 个文件</span>
        <span class="status-item" v-if="listLoadingMore">
          <LoadingOutlined spin /> 继续加载中…
          <template v-if="listLoadedPages > 0">（第 {{ listLoadedPages }} 批）</template>
          <a class="status-cancel-load" @click.stop="onCancelLoad">停止</a>
        </span>
        <span class="status-item" v-else-if="nextContinuationToken">还有更多对象；尚未读取完整目录</span>
        <span class="status-item" v-if="listLoadedPages">第 {{ windowStartPage + 1 }}–{{ listLoadedPages }} 批，缓存 {{ cachedRowCount }} 项 / 上限 1000</span>
        <span class="status-item" v-if="searchKeyword">仅筛选当前缓存，不搜索整个目录</span>
        <span class="status-item list-read-error" v-if="listError" role="status">{{ listErrorLabel }}</span>
        <button v-if="listError" type="button" :disabled="listLoadingMore" @click="$emit('retry-list')">重试文件列表</button>
        <button v-if="hasPreviousPage" type="button" :disabled="listLoadingMore" @click="$emit('load-previous')">读取较早一批</button>
        <button v-if="windowStartPage > 0" type="button" :disabled="listLoadingMore" @click="$emit('restart-list')">返回目录开头</button>
        <button v-if="nextContinuationToken && !listError" type="button" :disabled="listLoadingMore" @click="$emit('load-more')">加载下一批</button>
        <span class="status-item" v-if="currentDirectoryTotalSize > 0">
          <DatabaseOutlined /> {{ formatDirectorySize }}
        </span>
        <span class="status-item status-endpoint" v-if="endpoint" :title="endpoint">
          <InfoCircleOutlined /> {{ endpoint }}
        </span>
        <span class="status-item status-scope" v-if="scope" :title="scope">
          <FolderOutlined /> {{ scope }}
        </span>
        <span class="status-item status-selected" v-if="selectedRowKeys.length > 0">
          <CheckSquareOutlined /> 已选 {{ selectedRowKeys.length }}
          <template v-if="selectedOutsideWindow">（{{ selectedOutsideWindow }} 项不在当前缓存）</template>
          <button type="button" @click="$emit('clear-selection')">清空选择</button>
        </span>

        <!-- 全局实时网络传输速率（含目录导航、文件传输、媒体流） -->
        <a-popover placement="top" trigger="hover" overlay-class-name="traffic-popover">
          <template #content>
            <div class="traffic-detail-card">
              <div class="traffic-detail-title">网络吞吐 (当前会话)</div>
              <div class="traffic-detail-grid">
                <div class="traffic-detail-item">
                  <span class="detail-label">实时下行 (下载/浏览)</span>
                  <span class="detail-value down"><ArrowDownOutlined /> {{ formatSpeed(trafficStats.downloadSpeed) }}</span>
                </div>
                <div class="traffic-detail-item">
                  <span class="detail-label">实时上行 (上传/请求)</span>
                  <span class="detail-value up"><ArrowUpOutlined /> {{ formatSpeed(trafficStats.uploadSpeed) }}</span>
                </div>
                <div class="traffic-detail-divider"></div>
                <div class="traffic-detail-item">
                  <span class="detail-label">本次下行累计</span>
                  <span class="detail-value">{{ formatTrafficBytes(trafficStats.totalDownloaded) }}</span>
                </div>
                <div class="traffic-detail-item">
                  <span class="detail-label">本次上行累计</span>
                  <span class="detail-value">{{ formatTrafficBytes(trafficStats.totalUploaded) }}</span>
                </div>
              </div>
            </div>
          </template>
          <span
            class="status-item status-traffic"
            :class="{
              active: trafficStats.downloadSpeed > 50 || trafficStats.uploadSpeed > 50,
            }"
          >
            <span class="speed-unit speed-down" :class="{ running: trafficStats.downloadSpeed > 50 }">
              <ArrowDownOutlined /> {{ formatSpeed(trafficStats.downloadSpeed) }}
            </span>
            <span class="speed-unit speed-up" :class="{ running: trafficStats.uploadSpeed > 50 }">
              <ArrowUpOutlined /> {{ formatSpeed(trafficStats.uploadSpeed) }}
            </span>
          </span>
        </a-popover>
        <template v-if="!isVirtualBucketList && mountStatus !== 'none'">
          <span class="status-item">
            <span
              class="mount-indicator"
              :class="{
                mounted: mountStatus === 'mounted',
                'mount-loading': mountStatus === 'loading',
              }"
            ></span>
            {{
              mountStatus === 'loading'
                ? '操作中...'
                : mountStatus === 'mounted'
                  ? `已挂载 ${mountPoint}`
                  : '未挂载'
            }}
          </span>
          <span
            v-if="mountStatus === 'mounted' && vfsSyncState !== 'idle'"
            class="status-item vfs-sync-badge"
            :class="{
              'vfs-syncing': vfsSyncState === 'syncing',
              'vfs-synced': vfsSyncState === 'synced',
              'vfs-failed': vfsSyncState === 'failed',
            }"
          >
            <span class="vfs-sync-dot" :class="vfsSyncState"></span>
            {{ vfsSyncState === 'syncing' ? '同步中' : vfsSyncState === 'synced' ? '已同步' : '同步异常' }}
          </span>
          <a-tooltip v-if="vfsSyncState === 'failed' && vfsFailedFiles.length > 0" placement="topRight">
            <template #title>
              <div class="vfs-failed-popup">
                <div class="vfs-failed-title">同步异常文件</div>
                <div v-for="f in vfsFailedFiles" :key="f" class="vfs-failed-item">{{ f }}</div>
              </div>
            </template>
            <span class="vfs-failed-trigger"><QuestionCircleOutlined /></span>
          </a-tooltip>
        </template>
      </div>
      <a-pagination
        v-if="listLoadMode !== 'waterfall'"
        :total="dataSource.length"
        :current="pageCurrent"
        :pageSize="safePageSize"
        :pageSizeOptions="['10', '20', '50', '100']"
        show-less-items
        show-size-changer
        @change="onPageChange"
        @showSizeChange="onPageSizeChange"
      />
    </div>
  </div>
</template>

<script lang="ts">
import {
  computed,
  defineComponent,
  h,
  nextTick,
  onMounted,
  onUnmounted,
  reactive,
  ref,
  watch,
  type PropType,
} from 'vue';
import type { TableColumnType } from 'ant-design-vue';
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  CheckSquareOutlined,
  CloudUploadOutlined,
  CodeOutlined,
  DatabaseOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EyeOutlined,
  FileExcelOutlined,
  FileImageOutlined,
  FileOutlined,
  FilePdfOutlined,
  FileTextOutlined,
  FileWordOutlined,
  FileZipOutlined,
  FolderOutlined,
  InfoCircleOutlined,
  LoadingOutlined,
  QuestionCircleOutlined,
  ShareAltOutlined,
  SoundOutlined,
  VideoCameraOutlined,
} from '@ant-design/icons-vue';
import type { ObjectInfo } from '../../electron/preload/types';
import StringUtil from '../common/stringUtil';
import { useSettingStore } from '../store/setting';
import { fileEntryKey, fileListViewport, mergeVisibleSelection, FILE_LIST_DOM_LIMIT, FILE_LIST_ROW_HEIGHT } from '../common/file-list-window';

export type MountStatus = 'none' | 'mounted' | 'unmounted' | 'loading';
export type VfsSyncState = 'idle' | 'syncing' | 'synced' | 'failed';

export interface BucketMountInfo {
  mountPoint: string;
  mounted: boolean;
  loading: boolean;
}

export default defineComponent({
  name: 'ObjectTable',
  components: {
    ArrowDownOutlined,
    ArrowUpOutlined,
    CheckSquareOutlined,
    CloudUploadOutlined,
    DatabaseOutlined,
    DeleteOutlined,
    DownloadOutlined,
    EyeOutlined,
    FileOutlined,
    FolderOutlined,
    InfoCircleOutlined,
    LoadingOutlined,
    QuestionCircleOutlined,
    ShareAltOutlined,
  },
  props: {
    browseOnly: { type: Boolean, default: false },
    compact: { type: Boolean, default: false },
    dataSource: { type: Array as PropType<ObjectInfo[]>, default: () => [] },
    loading: { type: Boolean, default: false },
    selectedRowKeys: { type: Array as PropType<Array<string | number>>, default: () => [] },
    isVirtualBucketList: { type: Boolean, default: false },
    bucketMountInfoMap: {
      type: Object as PropType<Record<string, BucketMountInfo>>,
      default: () => ({}),
    },
    listLoadingMore: { type: Boolean, default: false },
    listLoadedPages: { type: Number, default: 0 },
    nextContinuationToken: { type: [String, null] as unknown as PropType<string | null>, default: null },
    listStatus: { type: String, default: 'idle' },
    listError: { type: String as PropType<string | null>, default: null },
    hasPreviousPage: { type: Boolean, default: false },
    windowStartPage: { type: Number, default: 0 },
    selectedOutsideWindow: { type: Number, default: 0 },
    cachedRowCount: { type: Number, default: 0 },
    searchKeyword: { type: String, default: '' },
    initialScrollTop: { type: Number, default: 0 },
    endpoint: { type: String, default: '' },
    scope: { type: String, default: '' },
    mountStatus: { type: String as PropType<MountStatus>, default: 'none' },
    mountPoint: { type: String, default: '' },
    vfsSyncState: { type: String as PropType<VfsSyncState>, default: 'idle' },
    vfsFailedFiles: { type: Array as PropType<string[]>, default: () => [] },
    pageCurrent: { type: Number, default: 1 },
    pageSize: { type: Number, default: 20 },
  },
  emits: [
    'update:selectedRowKeys',
    'selection-change',
    'row-select',
    'row-click',
    'row-dblclick',
    'row-contextmenu',
    'blank-contextmenu',
    'nav-hover',
    'nav-leave',
    'upload-to-directory',
    'download',
    'preview',
    'sign',
    'delete',
    'cancel-load',
    'load-more',
    'load-previous',
    'restart-list',
    'retry-list',
    'clear-selection',
    'scroll-change',
    'update:pageCurrent',
    'update:pageSize',
    'page-change',
    'page-size-change',
  ],
  setup(props, { emit }) {
    const settingStore = useSettingStore();
    const tableWrapperRef = ref<HTMLElement | null>(null);
    const customPaginationRef = ref<HTMLElement | null>(null);
    const tableScrollHeight = ref(400);
    const windowHeight = ref(typeof window !== 'undefined' ? window.innerHeight : 800);
    let layoutObserver: ResizeObserver | undefined;

    const calcTableScrollHeight = () => {
      const wrapper = tableWrapperRef.value;
      if (!wrapper) {
        tableScrollHeight.value = Math.max(windowHeight.value - 124, 200);
        return;
      }
      const paginationH = customPaginationRef.value?.offsetHeight || 42;
      const tableHeader = wrapper.querySelector('.ant-table-thead') as HTMLElement | null;
      const tableHeaderH = tableHeader?.offsetHeight || 40;
      const available = wrapper.clientHeight - paginationH - tableHeaderH;
      tableScrollHeight.value = Math.min(Math.max(available, 200), (FILE_LIST_DOM_LIMIT - 15) * FILE_LIST_ROW_HEIGHT);
    };

    const onResize = () => {
      windowHeight.value = window.innerHeight;
      calcTableScrollHeight();
    };

    onMounted(() => {
      window.addEventListener('resize', onResize);
      nextTick(() => {
        calcTableScrollHeight();
        layoutObserver = new ResizeObserver(calcTableScrollHeight);
        if (tableWrapperRef.value) layoutObserver.observe(tableWrapperRef.value);
        if (customPaginationRef.value) layoutObserver.observe(customPaginationRef.value);
        if (tableWrapperRef.value) {
          tableWrapperRef.value.addEventListener('scroll', handleTableBodyScroll, {
            capture: true,
            passive: true,
          } as any);
        }
      });
    });

    onUnmounted(() => {
      layoutObserver?.disconnect();
      window.removeEventListener('resize', onResize);
      if (tableWrapperRef.value) {
        tableWrapperRef.value.removeEventListener('scroll', handleTableBodyScroll, true as any);
      }
    });

    watch(
      () => [props.dataSource.length, props.loading, props.listLoadingMore, props.pageSize, props.pageCurrent],
      () => nextTick(calcTableScrollHeight),
    );

    const listLoadMode = computed(() => settingStore.listLoadMode || 'waterfall');
    const ROW_HEIGHT = FILE_LIST_ROW_HEIGHT;
    const scrollTop = ref(props.initialScrollTop);
    const safePageSize = computed(() => Math.max(1, Math.min(100, props.pageSize || 20)));
    const viewport = computed(() => fileListViewport(props.dataSource.length, scrollTop.value, tableScrollHeight.value, ROW_HEIGHT));
    const visibleSource = computed(() => {
      if (listLoadMode.value === 'waterfall') return props.dataSource.slice(viewport.value.start, viewport.value.end);
      const start = (props.pageCurrent - 1) * safePageSize.value;
      return props.dataSource.slice(start, start + safePageSize.value);
    });
    const virtualBody = defineComponent({
      inheritAttrs: false,
      setup(_props, { attrs, slots }) {
        const spacer = (height: number) => height > 0 ? h('tr', { 'aria-hidden': 'true', 'data-virtual-spacer': '', style: { height: height + 'px' } }, [
          h('td', { colspan: props.browseOnly ? 4 : 5, style: { height: height + 'px', padding: 0, border: 0, lineHeight: 0 } }),
        ]) : null;
        return () => h('tbody', attrs, listLoadMode.value === 'waterfall'
          ? [spacer(viewport.value.before), slots.default?.(), spacer(viewport.value.after)]
          : slots.default?.());
      },
    });
    const tableComponents = { body: { wrapper: virtualBody } };
    const setScrollOffset = (offset: number) => {
      scrollTop.value = offset;
      emit('scroll-change', offset);
      nextTick(() => {
        const body = tableWrapperRef.value?.querySelector('.ant-table-body');
        if (body) body.scrollTop = offset;
      });
    };
    watch(() => props.dataSource, (next, previous) => {
      const anchor = previous[Math.floor(scrollTop.value / ROW_HEIGHT)];
      const index = anchor ? next.findIndex(entry => fileEntryKey(entry) === fileEntryKey(anchor)) : -1;
      setScrollOffset(index < 0 ? 0 : index * ROW_HEIGHT + scrollTop.value % ROW_HEIGHT);
    });
    watch(() => [props.pageCurrent, props.pageSize, listLoadMode.value], () => setScrollOffset(0));
    onMounted(() => setScrollOffset(props.initialScrollTop));
    const handleTableBodyScroll = (event: Event) => {
      const target = event.target as HTMLElement | null;
      if (!target?.classList?.contains('ant-table-body')) return;
      if (scrollTop.value !== target.scrollTop) {
        scrollTop.value = target.scrollTop;
        emit('scroll-change', target.scrollTop);
      }
    };

    const listStats = computed(() => {
      let directoryCount = 0;
      let fileCount = 0;
      let totalSize = 0;
      const rows = props.dataSource || [];
      for (let i = 0; i < rows.length; i++) {
        const item = rows[i];
        if (item.type === 'directory') directoryCount += 1;
        else {
          fileCount += 1;
          totalSize += item.size || 0;
        }
      }
      return { directoryCount, fileCount, totalSize };
    });
    const directoryCount = computed(() => listStats.value.directoryCount);
    const fileCount = computed(() => listStats.value.fileCount);
    const currentDirectoryTotalSize = computed(() => listStats.value.totalSize);
    const formatDirectorySize = computed(() =>
      StringUtil.formatFileSize(currentDirectoryTotalSize.value),
    );

    const listErrorLabel = computed(() => {
      if (props.listError === 'REQUEST_CANCELLED') return '读取已停止；保留已有结果';
      if (props.listError === 'ACCESS_DENIED') return '没有读取权限；保留已有结果';
      if (props.listError === 'INVALID_FILE_PAGE') return '分页响应无效；未改变缓存范围';
      return '读取失败；保留已有结果';
    });
    const tableLocale = computed(() => ({ emptyText: props.loading ? ' '
      : props.searchKeyword ? '当前缓存内没有匹配项；未搜索整个目录'
        : props.listStatus === 'ready' && props.windowStartPage === 0 && !props.cachedRowCount ? '此目录为空'
          : props.listStatus === 'error' ? '本次读取未完成，请重试'
            : '当前批次没有条目；目录可能还有后续批次' }));

    const getFileIconInfo = (filename: string) => {
      const ext = (filename.includes('.') ? filename.slice(filename.lastIndexOf('.') + 1) : '').toLowerCase();
      if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'ico'].includes(ext)) {
        return { icon: FileImageOutlined, color: '#13c2c2' };
      }
      if (['pdf'].includes(ext)) return { icon: FilePdfOutlined, color: '#ff4d4f' };
      if (['xls', 'xlsx', 'csv'].includes(ext)) return { icon: FileExcelOutlined, color: '#52c41a' };
      if (['doc', 'docx'].includes(ext)) return { icon: FileWordOutlined, color: '#1677ff' };
      if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) return { icon: FileZipOutlined, color: '#faad14' };
      if (['mp4', 'mkv', 'mov', 'avi', 'webm'].includes(ext)) return { icon: VideoCameraOutlined, color: '#722ed1' };
      if (['mp3', 'wav', 'flac', 'aac', 'ogg'].includes(ext)) return { icon: SoundOutlined, color: '#eb2f96' };
      if (['txt', 'md', 'json', 'xml', 'yml', 'yaml', 'log', 'ini', 'conf'].includes(ext)) {
        return { icon: FileTextOutlined, color: '#8c8c8c' };
      }
      if (['js', 'ts', 'tsx', 'jsx', 'vue', 'py', 'go', 'java', 'c', 'cpp', 'rs', 'sh'].includes(ext)) {
        return { icon: CodeOutlined, color: '#2f54eb' };
      }
      if (['db', 'sqlite', 'sql'].includes(ext)) return { icon: DatabaseOutlined, color: '#faad14' };
      return { icon: FileOutlined, color: '#8c8c8c' };
    };

    const getFileIcon = (filename: string) => getFileIconInfo(filename).icon;

    const tableColumns = computed<TableColumnType<ObjectInfo>[]>(() => [
      { title: '文件名', dataIndex: 'name', key: 'name', ellipsis: true, width: props.compact ? 180 : undefined },
      {
        title: '文件大小',
        dataIndex: 'size',
        key: 'size',
        width: props.compact ? 90 : 120,
        ellipsis: false,
        customRender: (opt: any) => {
          const size = opt.record.size;
          return size ? StringUtil.formatFileSize(size) : '-';
        },
      },
      {
        title: '更新时间',
        dataIndex: 'lastModified',
        key: 'lastModified',
        width: props.compact ? 150 : 180,
        ellipsis: false,
        customRender: (opt: any) => {
          const date = opt.record.lastModified;
          return date ? StringUtil.formatDate(date) : '-';
        },
      },
      { title: '操作', dataIndex: 'action', key: 'action', width: props.compact ? 120 : 150 },
    ].filter(column => !props.browseOnly || column.dataIndex !== 'action'));

    const tableRowSelection = computed(() => ({
      selectedRowKeys: props.selectedRowKeys,
      onChange: (selectedRowKeys: Array<string | number>, selectedRows: ObjectInfo[]) => {
        const keys = mergeVisibleSelection(props.selectedRowKeys.map(String), visibleSource.value, selectedRowKeys.map(String));
        if (!keys) {
          emit('selection-change', [...new Set([...props.selectedRowKeys, ...selectedRowKeys])], selectedRows);
          return;
        }
        emit('update:selectedRowKeys', keys);
        emit('selection-change', keys, selectedRows);
      },
      onSelect: (
        record: ObjectInfo,
        selected: boolean,
        selectedRows: ObjectInfo[],
        nativeEvent: Event,
      ) => {
        emit('row-select', record, selected, selectedRows, nativeEvent);
      },
    }));

    const customTableRow = (record: ObjectInfo) => ({
      onContextmenu: (e: MouseEvent) => emit('row-contextmenu', e, record),
      onClick: (e: MouseEvent) => emit('row-click', e, record),
      onDblclick: (e: MouseEvent) => emit('row-dblclick', e, record),
    });

    const onBlankContextMenu = (e: MouseEvent) => emit('blank-contextmenu', e);

    const onPageChange = (page: number) => {
      emit('update:pageCurrent', page);
      emit('page-change', page);
    };
    const onPageSizeChange = (current: number, size: number) => {
      emit('update:pageSize', size);
      emit('page-size-change', current, size);
    };

    const onNavHover = (record: ObjectInfo, e: MouseEvent) => emit('nav-hover', record, e);
    const onNavLeave = (e: MouseEvent) => emit('nav-leave', e);
    const onUploadToDirectory = (record: ObjectInfo) => emit('upload-to-directory', record);
    const onDownload = (record: ObjectInfo) => emit('download', record);
    const onPreview = (record: ObjectInfo) => emit('preview', record);
    const onSign = (objectName: string) => emit('sign', objectName);
    const onDelete = (objectNames: string[]) => emit('delete', objectNames);
    const onCancelLoad = () => emit('cancel-load');

    // ── 全局实时网络流量监控 ──
    const trafficStats = reactive<{
      downloadSpeed: number;
      uploadSpeed: number;
      totalDownloaded: number;
      totalUploaded: number;
      activeSockets: number;
    }>({
      downloadSpeed: 0,
      uploadSpeed: 0,
      totalDownloaded: 0,
      totalUploaded: 0,
      activeSockets: 0,
    });

    let unsubscribeTraffic: (() => void) | null = null;

    onMounted(() => {
      const storage = (window as any).storage;
      if (storage?.getTrafficStats) {
        Object.assign(trafficStats, storage.getTrafficStats());
      }
      if (storage?.onTraffic) {
        unsubscribeTraffic = storage.onTraffic((stats: any) => {
          if (stats) {
            Object.assign(trafficStats, stats);
          }
        });
      }
    });

    onUnmounted(() => {
      if (unsubscribeTraffic) {
        unsubscribeTraffic();
        unsubscribeTraffic = null;
      }
    });

    const formatSpeed = (bytes: number) => {
      if (!bytes || bytes < 50) return '0 B/s';
      const units = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
      let val = bytes;
      let idx = 0;
      while (val >= 1024 && idx < units.length - 1) {
        val /= 1024;
        idx++;
      }
      return `${val >= 100 || idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
    };

    const formatTrafficBytes = (bytes: number) => {
      if (!bytes || bytes <= 0) return '0 B';
      const units = ['B', 'KB', 'MB', 'GB', 'TB'];
      let val = bytes;
      let idx = 0;
      while (val >= 1024 && idx < units.length - 1) {
        val /= 1024;
        idx++;
      }
      return `${val >= 100 || idx === 0 ? Math.round(val) : val.toFixed(2)} ${units[idx]}`;
    };

    return {
      tableWrapperRef,
      customPaginationRef,
      tableScrollHeight,
      tableColumns,
      tableLocale,
      visibleSource,
      fileEntryKey,
      tableComponents,
      safePageSize,
      listErrorLabel,
      tableRowSelection,
      customTableRow,
      getFileIcon,
      directoryCount,
      fileCount,
      currentDirectoryTotalSize,
      formatDirectorySize,
      listLoadMode,
      trafficStats,
      formatSpeed,
      formatTrafficBytes,
      onBlankContextMenu,
      onPageChange,
      onPageSizeChange,
      onNavHover,
      onNavLeave,
      onUploadToDirectory,
      onDownload,
      onPreview,
      onSign,
      onDelete,
      onCancelLoad,
    };
  },
});
</script>

<style lang="less">
.table-wrapper {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--ant-color-bg-container);
  overflow: hidden;

  .table-content {
    transition: opacity 0.2s ease;
  }

  .table-content-hidden {
    opacity: 0;
    pointer-events: none;
  }

  .content-custom-loader {
    --loader-size: 96px;
    --loader-track: rgba(148, 163, 184, 0.18);
    --loader-blue: #2f8cff;
    --loader-cyan: #18d6ff;
    --loader-violet: #8b5cf6;

    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 0;
    position: relative;
    width: var(--loader-size);
    height: var(--loader-size);
    margin: 0 auto;
    filter: drop-shadow(0 10px 26px rgba(47, 140, 255, 0.18));

    &::before {
      content: "";
      position: absolute;
      width: 14px;
      height: 14px;
      border-radius: 50%;
      border: 1px solid rgba(47, 140, 255, 0.38);
      background: rgba(24, 214, 255, 0.16);
      box-shadow: 0 0 18px rgba(24, 214, 255, 0.24);
    }

    .content-loader-ring {
      position: absolute;
      inset: 0;
      border-radius: 50%;
      background:
        conic-gradient(from 0deg, transparent 0 18%, var(--loader-blue) 22% 38%, transparent 44% 100%),
        conic-gradient(var(--loader-track), var(--loader-track));
      -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 4px), #000 calc(100% - 4px));
      mask: radial-gradient(farthest-side, transparent calc(100% - 4px), #000 calc(100% - 4px));

      &:nth-child(1) {
        animation: object-table-spin1 1.1s cubic-bezier(0.5, 0.1, 0.35, 0.9) infinite;
      }
      &:nth-child(2) {
        inset: 10px;
        background:
          conic-gradient(from 120deg, transparent 0 16%, var(--loader-cyan) 20% 42%, transparent 48% 100%),
          conic-gradient(var(--loader-track), var(--loader-track));
        -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 4px), #000 calc(100% - 4px));
        mask: radial-gradient(farthest-side, transparent calc(100% - 4px), #000 calc(100% - 4px));
        animation: object-table-spin2 1.6s cubic-bezier(0.45, 0, 0.25, 1) infinite;
      }
      &:nth-child(3) {
        inset: 20px;
        background:
          conic-gradient(from 240deg, transparent 0 14%, var(--loader-violet) 18% 40%, transparent 46% 100%),
          conic-gradient(var(--loader-track), var(--loader-track));
        -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 4px), #000 calc(100% - 4px));
        mask: radial-gradient(farthest-side, transparent calc(100% - 4px), #000 calc(100% - 4px));
        animation: object-table-spin3 2s cubic-bezier(0.45, 0, 0.2, 1) infinite;
      }
    }

    .content-loader-text {
      position: absolute;
      bottom: -34px;
      font-size: 13px;
      font-weight: 600;
      letter-spacing: 0;
      color: var(--ant-color-text-secondary);
    }
  }

  > .ant-spin-nested-loading,
  > .ant-spin-nested-loading > .ant-spin-container {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  > .ant-spin-nested-loading > div > .ant-spin {
    inset: 0;
    max-height: none;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  > .ant-spin-nested-loading > div > .ant-spin .ant-spin-dot {
    position: static;
    width: auto;
    height: auto;
    margin: 0;
    transform: none;
  }

  .ant-table-wrapper {
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }

  .ant-table {
    background: var(--ant-color-bg-container);

    .ant-table-thead > tr > th {
      padding: 8px 12px;
      font-size: 12px;
      font-weight: 600;
      background: var(--ant-color-bg-layout);
      border-bottom: 1px solid var(--ant-color-border);
      color: var(--ant-color-text-secondary);
    }

    .ant-table-tbody > tr > td {
      padding: 6px 12px;
      font-size: 12px;
      line-height: 20px;
      border-bottom: 1px solid var(--ant-color-fill-tertiary);
    }
    .ant-table-tbody > tr[data-row-key] > td { height: 36px; box-sizing: border-box; }
    .ant-table-tbody > tr[data-row-key] .file-name { white-space: nowrap; }

    .ant-table-tbody > tr:hover > td {
      background: var(--ant-color-bg-layout);
    }

    .ant-table-tbody > tr.ant-table-row-selected > td {
      background: #eff6ff;
      border-bottom-color: #dbeafe;
      .dark-theme & {
        background: rgba(255, 255, 255, 0.08);
        border-bottom-color: rgba(255, 255, 255, 0.12);
      }
    }

    .ant-table-row:hover .file-name {
      color: var(--theme-color, #4f46e5);
    }
  }

  .action-column {
    display: inline-flex;
    align-items: center;
  }

  .file-name {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 100%;
    color: var(--ant-color-text);

    .file-icon {
      font-size: 14px;
      flex-shrink: 0;
      color: var(--ant-color-text-secondary);
    }

    &.file-name-directory {
      font-weight: 500;
      color: var(--ant-color-text);

      .file-icon {
        color: var(--theme-color, var(--ant-color-text-secondary));
      }

      .bucket-mount-tag {
        font-size: 10px;
        line-height: 1;
        padding: 1px 4px;
        border-radius: 3px;
        background: #fff7ed;
        color: #d97706;
        border: 1px solid #fde68a;
        margin-left: 6px;
        flex-shrink: 0;

        &.bucket-mount-tag-mounted {
          background: #f0fdf4;
          color: #16a34a;
          border-color: #bbf7d0;
        }

        &.bucket-mount-tag-loading {
          background: #fffbeb;
          color: #d97706;
          border-color: #fde68a;
          animation: object-table-tag-pulse 1s ease-in-out infinite;
        }
      }
    }
  }
}

.custom-pagination {
  position: relative;
  z-index: 1;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  align-self: stretch;
  width: 100%;
  box-sizing: border-box;
  margin: 0 !important;
  padding: 6px 12px;
  border-top: 1px solid var(--ant-color-border-secondary);
  background-color: var(--ant-color-bg-container) !important;
  background: var(--ant-color-bg-container) !important;
  backdrop-filter: none;
  border-radius: 0 0 12px 12px;

  .status-bar {
    flex: 1;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px;
    font-size: 11px;
    color: var(--ant-color-text-secondary);
    min-width: 0;
    background: inherit;
    > button, .status-selected button {
      border: 1px solid var(--ant-color-border-secondary, #dbe2e8);
      border-radius: 4px;
      padding: 2px 6px;
      background: transparent;
      color: inherit;
      font: inherit;
      cursor: pointer;
    }
    button:disabled { opacity: 0.45; cursor: default; }

    .status-item {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      white-space: nowrap;

      .anticon {
        font-size: 12px;
        color: var(--ant-color-text-tertiary);
      }
    }

    .status-traffic {
      padding: 1px 6px;
      border-radius: 4px;
      background: var(--ant-color-fill-quaternary);
      cursor: pointer;
      user-select: none;
      transition: all 0.2s ease;
      font-family: Consolas, Monaco, "Courier New", monospace;
      gap: 6px;

      &:hover {
        background: var(--ant-color-fill-tertiary);
        color: var(--ant-color-text);
      }

      &.active {
        background: rgba(37, 99, 235, 0.08);
        border: 1px solid rgba(37, 99, 235, 0.2);
      }

      .speed-unit {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        color: var(--ant-color-text-tertiary);
        font-size: 11px;
        transition: color 0.15s;

        .anticon {
          font-size: 10px;
        }

        &.running {
          font-weight: 600;
        }

        &.speed-down.running {
          color: #2563eb;
          .anticon { color: #2563eb; }
        }

        &.speed-up.running {
          color: #16a34a;
          .anticon { color: #16a34a; }
        }
      }
    }

    .status-endpoint,
    .status-scope {
      max-width: 260px;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      color: var(--ant-color-text-tertiary);
    }

    .status-selected {
      color: #4f46e5;
      font-weight: 600;

      .anticon {
        color: #4f46e5;
      }
    }

    .mount-indicator {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--ant-color-text-quaternary);

      &.mounted {
        background: #22c55e;
      }

      &.mount-loading {
        background: #f59e0b;
        animation: object-table-dot-pulse 1s ease-in-out infinite;
      }
    }

    .vfs-sync-badge {
      font-size: 12px;
      display: inline-flex;
      align-items: center;
      gap: 4px;

      .vfs-sync-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        display: inline-block;

        &.syncing {
          background: #f59e0b;
          animation: object-table-vfs-breathing 1.5s ease-in-out infinite;
        }

        &.synced {
          background: #22c55e;
          animation: object-table-vfs-flash 0.6s ease-out;
        }

        &.failed {
          background: #ef4444;
          animation: object-table-vfs-breathing-red 1.5s ease-in-out infinite;
        }
      }

      &.vfs-syncing { color: #f59e0b; }
      &.vfs-synced { color: #22c55e; }
      &.vfs-failed { color: #ef4444; }
    }

    .vfs-failed-trigger {
      color: #ef4444;
      cursor: pointer;
      font-size: 12px;
      margin-left: 2px;
    }
  }

  .vfs-failed-popup {
    .vfs-failed-title {
      font-weight: 600;
      margin-bottom: 4px;
      color: #ef4444;
    }

    .vfs-failed-item {
      font-size: 12px;
      color: var(--ant-color-text-tertiary);
      line-height: 18px;
    }
  }

  .ant-pagination {
    font-size: 12px;

    .ant-pagination-item,
    .ant-pagination-prev,
    .ant-pagination-next {
      min-width: 24px;
      height: 24px;
      line-height: 22px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--ant-color-text-secondary);
      margin-right: 2px;
      font-size: 12px;

      a {
        color: var(--ant-color-text-secondary);
        padding: 0 6px;
      }

      &:hover {
        background: var(--ant-color-fill-tertiary);

        a {
          color: var(--ant-color-text);
        }
      }
    }

    .ant-pagination-item-active {
      background: var(--ant-color-bg-container);
      border-color: var(--ant-color-border);
      font-weight: 600;

      a {
        color: var(--theme-color, var(--ant-color-text));
      }
    }

    .ant-pagination-jump-prev .ant-pagination-item-link-icon,
    .ant-pagination-jump-next .ant-pagination-item-link-icon {
      color: var(--ant-color-text-tertiary);
    }

    .ant-pagination-options {
      .ant-select {
        font-size: 12px;

        .ant-select-selector {
          height: 24px !important;
          min-height: 24px !important;
          padding: 0 4px !important;
          border-color: var(--ant-color-border) !important;
        }

        .ant-select-selection-item {
          line-height: 22px !important;
          font-size: 12px;
        }

        .ant-select-arrow {
          inset-inline-end: 4px;
        }
      }
    }
  }
}

.status-cancel-load {
  margin-left: 8px;
  color: var(--ant-color-primary);
  cursor: pointer;
}
.status-cancel-load:hover {
  text-decoration: underline;
}

@keyframes object-table-spin1 {
  to { transform: rotate(1turn); }
}
@keyframes object-table-spin2 {
  to { transform: rotate(-1turn); }
}
@keyframes object-table-spin3 {
  to { transform: rotate(1turn); }
}
@keyframes object-table-tag-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.5; }
}
@keyframes object-table-dot-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.4; }
}
@keyframes object-table-vfs-breathing {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.5; transform: scale(0.85); }
}
@keyframes object-table-vfs-breathing-red {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.5; transform: scale(0.85); }
}
@keyframes object-table-vfs-flash {
  0% { transform: scale(1.4); opacity: 0.4; }
  100% { transform: scale(1); opacity: 1; }
}

.traffic-detail-card {
  padding: 6px 4px;
  min-width: 200px;
  display: flex;
  flex-direction: column;
  gap: 8px;

  .traffic-detail-title {
    font-size: 12px;
    font-weight: 600;
    color: var(--ant-color-text);
    padding-bottom: 6px;
    border-bottom: 1px solid var(--ant-color-border-secondary);
  }

  .traffic-detail-grid {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .traffic-detail-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 11px;

    .detail-label {
      color: var(--ant-color-text-secondary);
    }

    .detail-value {
      font-weight: 500;
      font-family: Consolas, Monaco, "Courier New", monospace;
      color: var(--ant-color-text);

      &.down {
        color: #2563eb;
      }

      &.up {
        color: #16a34a;
      }
    }
  }

  .traffic-detail-divider {
    height: 1px;
    background: var(--ant-color-border-secondary);
    margin: 2px 0;
  }
}
</style>
