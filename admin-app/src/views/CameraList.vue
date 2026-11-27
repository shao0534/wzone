<template>
  <div class="camera-list">
    <!-- 工具栏 -->
    <div class="toolbar">
      <el-input v-model="keyword" placeholder="搜索摄像头名称" size="small" style="width: 240px"
        @keyup.enter.native="search" clearable @clear="search" />
      <!-- 新增/上传视频按钮按当前角色权限显隐(配置开放才展示, 且服务端二次校验) -->
      <el-button v-if="can('add')" size="small" type="primary" @click="openCreate">新增摄像头</el-button>
      <el-button v-if="can('uploadVideo')" size="small" type="success" @click="openUpload">上传视频</el-button>
      <el-button size="small" @click="fetchList">刷新</el-button>
      <!-- 权限申请入口(原 admin-header 去掉后移到这里, 占位在刷新按钮行右侧) -->
      <el-button size="small" class="apply-btn" @click="goApply">申请权限</el-button>
    </div>

    <!--
      摄像头表格: 使用原生 table 而非 el-table。
      原因: el-table 在本项目(qiankun + Vue 2.7 + experimentalStyleIsolation + 常驻隐藏挂载)
      环境下反复出现"有数据但表头/行完全不渲染、高度塌陷"的问题(分页/按钮均正常, 仅 el-table 异常),
      多次通过 doLayout / ResizeObserver / visibility 切换均无法稳定修复。
      原生 table 无内部布局计算依赖, 可 100% 稳定渲染, 样式对齐 element-ui 视觉。
    -->
    <div class="table-wrap">
      <table class="data-table">
        <colgroup>
          <col style="width: 70px" />
          <col />
          <col />
          <col style="width: 140px" />
          <col style="width: 60px" />
          <col style="width: 300px" />
        </colgroup>
        <thead>
          <tr>
            <th>ID</th>
            <th>名称</th>
            <th>地址</th>
            <th>地址编号</th>
            <th>状态</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in cameras" :key="row.id">
            <td>{{ row.id }}</td>
            <td class="ellipsis" :title="row.cameraName">
              <span class="name-cell">
                <svg class="type-ico" viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">
                  <title>{{ typeDef(row).label }}</title>
                  <path :d="typeDef(row).path" :fill="typeDef(row).color" />
                </svg>
                <span>{{ row.cameraName }}</span>
              </span>
            </td>
            <td class="ellipsis" :title="row.address">{{ row.address }}</td>
            <td class="ellipsis" :title="row.addressNum">{{ row.addressNum }}</td>
            <td>
              <el-tag :type="Number(row.state) === 1 ? 'success' : 'info'" size="mini">
                {{ Number(row.state) === 1 ? '在线' : '离线' }}
              </el-tag>
            </td>
            <td>
              <!-- 行内操作按当前角色权限显隐 -->
              <el-button v-if="can('edit')" size="mini" @click="openEdit(row)">修改</el-button>
              <el-button v-if="can('linkVideo')" size="mini" @click="openLink(row)">链接</el-button>
              <el-button v-if="can('playVideo')" size="mini" type="primary" @click="openPlay(row)">播放</el-button>
              <el-button v-if="can('delete')" size="mini" type="danger" @click="remove(row)">删除</el-button>
            </td>
          </tr>
          <tr v-if="!cameras.length">
            <td colspan="6" class="empty-cell">
              {{ loading ? '加载中...' : '暂无数据' }}
            </td>
          </tr>
        </tbody>
      </table>
      <!-- 加载遮罩 -->
      <div v-if="loading" class="table-loading">
        <span class="spinner"></span>
        <span>加载中...</span>
      </div>
    </div>

    <!-- 分页 -->
    <el-pagination class="pager" background layout="prev, pager, next" :total="total"
      :page-size="pageSize" :current-page="page" @current-change="changePage" />

    <!-- 新增/修改弹窗(自建弹窗, 见 ModalBox.vue 顶部注释说明为何不用 el-dialog) -->
    <ModalBox :title="form.id ? '修改摄像头' : '新增摄像头'" :visible="formVisible" width="480px"
      @close="formVisible = false">
      <el-form label-width="90px" size="small">
        <el-form-item label="名称"><el-input v-model="form.cameraName" /></el-form-item>
        <el-form-item label="地址"><el-input v-model="form.address" /></el-form-item>
        <el-form-item label="地址编号"><el-input v-model="form.addressNum" /></el-form-item>
        <el-form-item label="经度"><el-input v-model="form.longitude" /></el-form-item>
        <el-form-item label="纬度"><el-input v-model="form.latitude" /></el-form-item>
        <el-form-item label="状态">
          <el-radio-group v-model="form.state">
            <el-radio :label="1">在线</el-radio>
            <el-radio :label="0">离线</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="类别">
          <el-radio-group v-model="form.type">
            <el-radio v-for="t in cameraTypes" :key="t.value" :label="t.value">{{ t.label }}</el-radio>
          </el-radio-group>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button size="small" @click="formVisible = false">取消</el-button>
        <el-button size="small" type="primary" @click="saveForm">保存</el-button>
      </template>
    </ModalBox>

    <!-- 链接视频弹窗 -->
    <ModalBox title="链接摄像头生成视频" :visible="linkVisible" width="480px" @close="linkVisible = false">
      <el-form label-width="90px" size="small">
        <el-form-item label="摄像头">{{ linkForm.cameraName }}</el-form-item>
        <el-form-item label="视频地址">
          <el-input v-model="linkForm.videoUrl" placeholder="请输入视频流地址(mp4 / m3u8)" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button size="small" @click="linkVisible = false">取消</el-button>
        <el-button size="small" type="primary" @click="saveLink">确认链接</el-button>
      </template>
    </ModalBox>

    <!-- 播放视频弹窗: 通过带权限校验的接口取视频地址, 原生 video 播放 -->
    <ModalBox :title="playTitle" :visible="playVisible" width="860px" @close="closePlay">
      <div class="play-box">
        <video v-if="playUrl" ref="videoEl" class="play-video" :src="playUrl" controls playsinline preload="metadata" />
        <div v-else class="play-empty">{{ playError || '该摄像头暂无视频地址' }}</div>
      </div>
      <template #footer>
        <el-button size="small" @click="closePlay">关闭</el-button>
      </template>
    </ModalBox>

    <!-- 上传视频弹窗: 大文件批量上传(分片/秒传/断点续传) -->
    <ModalBox title="批量上传视频生成离线摄像头" :visible="uploadVisible" width="720px" @close="onUploadClose">
      <div class="batch-upload">
        <el-form label-width="78px" size="small" class="batch-meta">
          <el-form-item label="名称前缀" required><el-input v-model="uploadForm.cameraName" placeholder="必填, 作为摄像头名称前缀" /></el-form-item>
          <el-form-item label="地址" required><el-input v-model="uploadForm.address" placeholder="必填" /></el-form-item>
          <el-form-item label="经度"><el-input v-model="uploadForm.longitude" placeholder="默认 116.4" /></el-form-item>
          <el-form-item label="纬度"><el-input v-model="uploadForm.latitude" placeholder="默认 39.9" /></el-form-item>
        </el-form>
        <div class="batch-bar">
          <input ref="fileInput" type="file" accept=".mp4,.mov,.webm,.mkv,.m4v,video/*" multiple @change="onFilesChange" />
          <span class="batch-tip">支持 MP4/MOV/WebM/MKV · 分片 5MB(弱网 2MB) · 秒传/断点续传</span>
        </div>
        <div v-if="uploadTasks.length" class="task-list">
          <div v-for="t in uploadTasks" :key="t.uploadId" class="task-row">
            <div class="task-head">
              <span class="task-name" :title="t.fileName">{{ t.fileName }}</span>
              <span class="task-size">{{ formatSize(t.fileSize) }}</span>
              <span class="task-status" :class="'st-' + t.status">{{ statusText(t.status) }}</span>
              <span class="task-actions">
                <el-button v-if="t.status === 2 && !t.paused" size="mini" @click="pauseOne(t)">暂停</el-button>
                <el-button v-if="t.status === 2 && t.paused" size="mini" @click="resumeOne(t)">继续</el-button>
                <el-button v-if="t.status === 5" size="mini" type="warning" @click="retryOne(t)">重试</el-button>
                <!-- 取消 icon: 上传中可中断并清理分片; 已上传完成可移出待创建列表 -->
                <i class="el-icon-close task-cancel-icon" :title="t.status === 3 ? '移除该视频, 不创建摄像头' : '取消上传'" @click="removeTask(t)" />
              </span>
            </div>
            <el-progress :percentage="t.progress" :status="t.status === 3 ? 'success' : (t.status === 5 ? 'exception' : undefined)" />
            <div v-if="t.error" class="task-error">{{ t.error }}</div>
          </div>
        </div>
        <div v-else class="batch-empty">选择视频文件后点击「确定」批量生成</div>
      </div>
      <template #footer>
        <el-button size="small" @click="onUploadClose">关闭</el-button>
        <el-button size="small" type="primary" :disabled="!pendingFiles.length" @click="confirmBatch">确定({{ uploadedCount }}/{{ pendingFiles.length }})</el-button>
      </template>
    </ModalBox>

    <!-- 删除确认弹窗(替代 $confirm, 原 MessageBox 挂 body 后样式失效会显示在左下角) -->
    <ModalBox title="提示" :visible="confirmVisible" width="400px" @close="cancelDelete">
      <div class="confirm-body">
        <span class="confirm-icon">!</span>
        <span class="confirm-text">{{ confirmText }}</span>
      </div>
      <template #footer>
        <el-button size="small" @click="cancelDelete">取消</el-button>
        <el-button size="small" type="danger" :loading="deleting" @click="doDelete">确定</el-button>
      </template>
    </ModalBox>

    <!-- 批量创建失败弹窗: 明确展示服务端错误, 不用易被遮挡的 toast -->
    <ModalBox title="批量创建失败" :visible="batchErrorVisible" width="480px" @close="batchErrorVisible = false">
      <div class="confirm-body">
        <span class="confirm-icon">!</span>
        <span class="confirm-text">{{ batchErrorText }}</span>
      </div>
      <template #footer>
        <el-button size="small" type="primary" @click="batchErrorVisible = false">关闭</el-button>
      </template>
    </ModalBox>
  </div>
</template>

<script>
import { createCamera, updateCamera, deleteCamera, linkVideo, getCameraVideoUrl, batchCreateCameras } from '../api/camera';
import {
  STATUS_TEXT, submitUpload, resumeTasks, pauseTask, resumeTask, cancelTask,
  connectUploadSocket, onUploadStatus,
} from '../utils/uploadQueue';
import { all as idbAll } from '../utils/idb';
import { CAMERA_TYPES, cameraTypeOf } from '../utils/cameraType';
import { broadcastCameraMutated } from '../micro';
import { toast } from '../utils/toast';
import ModalBox from '../components/ModalBox.vue';

const emptyForm = () => ({
  id: null, cameraName: '', address: '', addressNum: '', longitude: '', latitude: '', state: 1, type: 1,
});

export default {
  name: 'CameraList',
  components: { ModalBox },
  data() {
    return {
      keyword: '',
      cameraTypes: CAMERA_TYPES,
      formVisible: false,
      linkVisible: false,
      playVisible: false,
      playUrl: '',
      playError: '',
      uploadVisible: false,
      uploadTasks: [],        // 批量上传任务列表(状态/进度由 uploadQueue 回调更新)
      pendingFiles: [],       // 已选择但未开始的文件
      _offStatus: null,       // WS 状态订阅取消函数
      _statusFileMap: {},     // uploadId -> File, 用于重试/恢复
      // 删除确认(替代 $confirm)
      confirmVisible: false,
      confirmText: '',
      batchErrorVisible: false,
      batchErrorText: '',
      confirmRow: null,
      deleting: false,
      form: emptyForm(),
      linkForm: { id: null, cameraName: '', videoUrl: '' },
      playForm: { id: null, cameraName: '' },
      uploadForm: { cameraName: '', address: '', longitude: '', latitude: '' },
      uploadFile: null,
    };
  },
  computed: {
    cameras() { return this.$store.state.cameras; },
    playTitle() { return this.playForm.cameraName ? `播放视频 - ${this.playForm.cameraName}` : '播放视频'; },
    uploadedCount() { return this.uploadTasks.filter((t) => !t._preview && t.status === 3 && t.videoUrl).length; },
    total() { return this.$store.state.total; },
    page() { return this.$store.state.page; },
    pageSize() { return this.$store.state.pageSize; },
    loading() { return this.$store.state.loading; },
  },
  created() { this.fetchList(); },
  beforeDestroy() {
    if (this._offStatus) { this._offStatus(); this._offStatus = null; }
  },
  methods: {
    can(key) { return this.$store.getters.can(key); },

    // 摄像头类别定义(名称前的图标)
    typeDef(row) { return cameraTypeOf(row.type); },

    goApply() { this.$router.push('/apply'); },

    search() {
      this.$store.commit('setPage', 1);
      this.$store.commit('setKeyword', this.keyword);
      this.fetchList();
    },
    changePage(p) {
      this.$store.commit('setPage', p);
      this.fetchList();
    },
    fetchList() { this.$store.dispatch('fetchCameras').catch((e) => toast.error(e.message)); },

    openCreate() { this.form = emptyForm(); this.formVisible = true; },
    openEdit(row) {
      this.form = {
        id: row.id, cameraName: row.cameraName, address: row.address, addressNum: row.addressNum,
        longitude: row.longitude, latitude: row.latitude, state: row.state, type: row.type || 1,
      };
      this.formVisible = true;
    },
    async saveForm() {
      try {
        const isEdit = !!this.form.id;
        if (isEdit) await updateCamera(this.form.id, this.form);
        else await createCamera(this.form);
        toast.success('保存成功');
        this.formVisible = false;
        this.fetchList();
        // 通知监控端立即同步(增删改都会影响地图/列表)
        broadcastCameraMutated({ action: isEdit ? 'update' : 'create', id: this.form.id });
      } catch (e) { toast.error(e.message); }
    },

    openLink(row) {
      this.linkForm = { id: row.id, cameraName: row.cameraName, videoUrl: '' };
      this.linkVisible = true;
    },
    /**
     * 保存摄像头视频链接
     * 将视频地址与摄像头ID进行关联，成功后刷新列表
     * @returns {Promise<void>}
     */
    async saveLink() {
      // 验证视频地址必填
      if (!this.linkForm.videoUrl) return toast.warning('请输入视频地址');
      try {
        // 调用接口关联视频链接
        await linkVideo(this.linkForm.id, this.linkForm.videoUrl);
        toast.success('链接成功');
        this.linkVisible = false;
        this.fetchList();
        broadcastCameraMutated({ action: 'link', id: this.linkForm.id });
      } catch (e) { toast.error(e.message); }
    },

    // 播放视频: 先经服务端 playVideo 权限校验取地址, 再交给原生 video 播放
    async openPlay(row) {
      this.playForm = { id: row.id, cameraName: row.cameraName };
      this.playUrl = '';
      this.playError = '';
      this.playVisible = true;
      try {
        const data = await getCameraVideoUrl(row.id);
        const url = data && data.videoUrl;
        if (!url) { this.playError = '该摄像头暂无视频地址'; return; }
        // 原生 video 不支持 HLS(m3u8), 明确提示而不是静默黑屏
        if (/\.m3u8(?:\?|$)/i.test(url)) {
          this.playError = '该视频为 HLS(m3u8) 流, 当前播放器暂不支持, 请在摄像头监控页查看';
          return;
        }
        this.playUrl = url;
        this.$nextTick(() => {
          const el = this.$refs.videoEl;
          if (el && el.play) el.play().catch(() => {});
        });
      } catch (e) { this.playError = e.message || '视频地址获取失败'; }
    },
    closePlay() {
      const el = this.$refs.videoEl;
      if (el) { try { el.pause(); el.removeAttribute('src'); el.load(); } catch {} }
      this.playVisible = false;
      this.playUrl = '';
      this.playError = '';
    },

    // 删除: 打开自建确认弹窗(不用 $confirm)
    remove(row) {
      this.confirmRow = row;
      this.confirmText = `确认删除摄像头「${row.cameraName}」?`;
      this.confirmVisible = true;
    },
    cancelDelete() {
      this.confirmVisible = false;
      this.confirmRow = null;
    },
    async doDelete() {
      if (!this.confirmRow) return;
      this.deleting = true;
      try {
        const result = await deleteCamera(this.confirmRow.id);
        toast.success(result && result.videoDeleted ? '删除成功, 已清理关联视频' : '删除成功');
        broadcastCameraMutated({ action: 'delete', id: this.confirmRow.id });
        this.confirmVisible = false;
        this.confirmRow = null;
        this.fetchList();
      } catch (e) {
        toast.error(e.message);
      } finally {
        this.deleting = false;
      }
    },

    // ---- 批量分片上传 ----
    openUpload() {
      this.uploadForm = { cameraName: '', address: '', longitude: '', latitude: '' };
      this.uploadTasks = [];
      this.pendingFiles = [];
      this._statusFileMap = {};
      this.uploadVisible = true;
      // 建立状态通道 + 订阅服务端权威状态(合并完成/跨端续传)
      const user = this.$store.state.userName || 'root01';
      connectUploadSocket(user);
      if (!this._offStatus) {
        this._offStatus = onUploadStatus((msg) => {
          if (msg.type !== 'upload:status') return;
          const i = this.uploadTasks.findIndex((x) => x.uploadId === msg.uploadId);
          if (i < 0) return;
          // 服务端权威状态覆盖本地(合并中/完成/失败/取消); 进度不覆盖, 始终以本地字节为准
          const t = { ...this.uploadTasks[i], status: msg.status };
          if (msg.paused !== undefined) t.paused = !!msg.paused;
          if (msg.videoUrl) t.videoUrl = msg.videoUrl;
          this.$set(this.uploadTasks, i, t);
        });
      }
      // 从 IndexedDB 恢复未完成任务(仅提示; 需重新选择对应文件才能续传)
      this.restoreHint();
    },

    async restoreHint() {
      try {
        const saved = await idbAll();
        const unfinished = saved.filter((t) => [1, 2, 5].includes(t.status));
        if (unfinished.length) {
          toast.info(`检测到 ${unfinished.length} 个未完成的上传任务, 重新选择相同文件可断点续传`);
        }
      } catch { /* IndexedDB 不可用时静默 */ }
    },

    onUploadClose() {
      this.uploadVisible = false;
      // 不中断进行中的上传; 仅取消订阅由组件销毁时处理
    },

    // 上传前格式校验: 扩展名白名单, 不合格的跳过并提示
    // 选择文件后立即开始上传分片; 「确定」只负责批量创建摄像头
    onFilesChange(e) {
      const files = Array.from(e.target.files || []);
      const okExt = /\.(mp4|mov|webm|mkv|m4v)$/i;
      const valid = [];
      for (const f of files) {
        if (!okExt.test(f.name)) { toast.warning(`已跳过不支持的格式: ${f.name}`); continue; }
        if (f.size > 10 * 1024 * 1024 * 1024) { toast.warning(`文件超过 10GB 上限: ${f.name}`); continue; }
        valid.push(f);
      }
      this.pendingFiles = valid;
      this.uploadTasks = [];
      this._statusFileMap = {};
      if (valid.length) {
        toast.success(`已选择 ${valid.length} 个文件, 正在上传`);
        this.startUploads(valid);
      }
      // 允许重复选择同一文件
      if (this.$refs.fileInput) this.$refs.fileInput.value = '';
    },

    // 选择文件后立即执行: 只上传并合并成视频地址, 不生成摄像头
    startUploads(files) {
      if (!files.length) return;
      const hooks = {
        onTask: (t) => {
          const i = this.uploadTasks.findIndex((x) => x.uploadId === t.uploadId);
          if (i >= 0) this.$set(this.uploadTasks, i, { ...t });
          // 已取消的任务不再重新入列(合并/分片回调可能晚于取消到达)
          else if (!t.cancelled && t.status !== 6) this.uploadTasks.push({ ...t });
        },
        onDone: (result, task) => {
          const i = this.uploadTasks.findIndex((x) => x.uploadId === task.uploadId);
          if (i >= 0) this.$set(this.uploadTasks, i, { ...task, videoUrl: result.videoUrl });
        },
        onError: (err) => toast.error(err && err.message || '文件上传失败'),
      };
      (async () => {
        // 先尝试从 IndexedDB 恢复(同文件名+大小), 未匹配的作为新任务提交
        const restored = await resumeTasks(files, {}, hooks);
        for (const t of restored) {
          const f = files.find((x) => `${x.name}|${x.size}` === `${t.fileName}|${t.fileSize}`);
          if (f) this._statusFileMap[t.uploadId] = f;
        }
        const restoredKeys = new Set(restored.map((t) => `${t.fileName}|${t.fileSize}`));
        for (const file of files) {
          if (restoredKeys.has(`${file.name}|${file.size}`)) continue;
          const task = await submitUpload(file, {}, hooks);
          this._statusFileMap[task.uploadId] = file;
        }
      })().catch((e) => toast.error(e.message));
    },

    metaForFileName(fileName) {
      const prefix = (this.uploadForm.cameraName || '').trim();
      const base = fileName.replace(/\.[^.]+$/, '');
      return {
        cameraName: `${prefix}-${base}`,
        address: (this.uploadForm.address || '').trim(),
        longitude: this.uploadForm.longitude || 116.4,
        latitude: this.uploadForm.latitude || 39.9,
      };
    },
    batchMeta(file) { return this.metaForFileName(file.name); },

    // 「确定」: 校验必填项 + 等待全部上传完成, 再一次性批量创建离线摄像头
    async confirmBatch() {
      if (!this.pendingFiles.length) return toast.warning('请选择视频文件');
      // 名称前缀与地址为必填: 点击「确定」时统一校验
      const prefix = (this.uploadForm.cameraName || '').trim();
      const address = (this.uploadForm.address || '').trim();
      if (!prefix) return toast.warning('请填写名称前缀');
      if (!address) return toast.warning('请填写地址');
      this.uploadForm.cameraName = prefix;
      this.uploadForm.address = address;

      const ready = this.uploadTasks.filter((t) => !t._preview && t.status === 3 && t.videoUrl);
      if (ready.length !== this.pendingFiles.length) {
        return toast.warning(`还有 ${this.pendingFiles.length - ready.length} 个文件未上传完成, 请稍候`);
      }

      const items = ready.map((t) => {
        const meta = this.metaForFileName(t.fileName);
        return {
          uploadId: t.uploadId,
          cameraName: meta.cameraName,
          address: meta.address,
          longitude: meta.longitude,
          latitude: meta.latitude,
        };
      });
      try {
        const result = await batchCreateCameras(items);
        toast.success(`批量创建 ${result.count || items.length} 个离线摄像头成功`);
        this.uploadVisible = false;
        this.pendingFiles = [];
        this.uploadTasks = [];
        this._statusFileMap = {};
        this.fetchList();
        broadcastCameraMutated({ action: 'upload' });
      } catch (e) {
        this.batchErrorText = e.message || '批量创建失败';
        this.batchErrorVisible = true;
      }
    },

    statusText(s) { return STATUS_TEXT[s] || '未知'; },
    formatSize(n) {
      if (!n) return '0 B';
      const u = ['B', 'KB', 'MB', 'GB'];
      const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
      return `${(n / Math.pow(1024, i)).toFixed(1)} ${u[i]}`;
    },
    pauseOne(t) { pauseTask(t); },
    resumeOne(t) { resumeTask(t); },
    async cancelOne(t) { await cancelTask(t); this.$set(this.uploadTasks, this.uploadTasks.indexOf(t), { ...t }); },

    // 任务行取消 icon: 上传中中断上传, 已上传完成则移出待创建列表(不删文件, 可能被秒传复用)
    async removeTask(t) {
      const idx = this.uploadTasks.findIndex((x) => x.uploadId === t.uploadId);
      if (idx < 0) return;
      if ([1, 2, 4, 5].includes(t.status)) {
        await this.cancelOne(t);
      }
      this.uploadTasks.splice(idx, 1);
      const fi = this.pendingFiles.findIndex((f) => `${f.name}|${f.size}` === `${t.fileName}|${t.fileSize}`);
      if (fi >= 0) this.pendingFiles.splice(fi, 1);
      delete this._statusFileMap[t.uploadId];
      if (t.status === 3) toast.info('已移除该视频, 不会创建摄像头');
    },

    async retryOne(t) {
      const file = this._statusFileMap[t.uploadId];
      if (!file) { toast.warning('请重新选择该文件以续传'); return; }
      const oldId = t.uploadId;
      t.status = 1; t.error = null; t.paused = false; t.cancelled = false;
      this.$set(this.uploadTasks, this.uploadTasks.indexOf(t), { ...t });
      // 复用原 uploadId 重新走 check, 服务端已有分片会断点续传(不重传)
      await submitUpload(file, this.batchMeta(file), {
        onTask: (x) => {
          const i = this.uploadTasks.findIndex((y) => y.uploadId === x.uploadId);
          if (i >= 0) this.$set(this.uploadTasks, i, { ...x });
        },
        onDone: () => { this.fetchList(); broadcastCameraMutated({ action: 'upload' }); toast.success('上传完成'); },
        onError: () => {},
      }, oldId);
    },
  },
};
</script>

<style scoped lang="less">
.camera-list { background: #fff; border-radius: 6px; padding: 16px; }
.toolbar { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
.toolbar .apply-btn { margin-left: auto; }
.pager { margin-top: 12px; text-align: right; }

// 原生表格, 对齐 element-ui 视觉
.table-wrap {
  position: relative;
  border: 1px solid #ebeef5;
  border-radius: 4px;
  overflow: auto;
}
.data-table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
  font-size: 13px;
  color: #606266;

  th,
  td {
    padding: 6px 8px;
    text-align: left;
    border-bottom: 1px solid #ebeef5;
    vertical-align: middle;
  }
  th {
    background: #f5f7fa;
    color: #909399;
    font-weight: 600;
    white-space: nowrap;
    position: sticky;
    top: 0;
    z-index: 1;
  }
  tbody tr:last-child td { border-bottom: none; }
  tbody tr:hover { background: #f5f7fa; }

  .ellipsis {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  // 类别图标 + 名称
  .name-cell {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    max-width: 100%;
    vertical-align: middle;

    .type-ico { flex-shrink: 0; display: block; }
    span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  }
  .empty-cell {
    text-align: center;
    color: #909399;
    padding: 32px 10px;
  }
}
.table-loading {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  background: rgba(255, 255, 255, 0.7);
  color: #409eff;
  font-size: 13px;
}
.spinner {
  width: 16px;
  height: 16px;
  border: 2px solid #c6e2ff;
  border-top-color: #409eff;
  border-radius: 50%;
  animation: tbl-spin 0.7s linear infinite;
}
@keyframes tbl-spin {
  to { transform: rotate(360deg); }
}

// 删除确认弹窗内容
.confirm-body {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 4px 0 8px;
}
.confirm-icon {
  flex-shrink: 0;
  width: 20px;
  height: 20px;
  line-height: 20px;
  text-align: center;
  border-radius: 50%;
  background: #fdf6ec;
  color: #e6a23c;
  font-size: 13px;
  font-weight: 700;
}
.confirm-text {
  font-size: 14px;
  line-height: 20px;
  color: #606266;
  word-break: break-all;
}

// 播放视频弹窗
.play-box {
  min-height: 260px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #000;
  border-radius: 4px;
  overflow: hidden;
}
.play-video {
  width: 100%;
  max-height: 62vh;
  display: block;
  outline: none;
}
.play-empty {
  padding: 40px 20px;
  color: #e0e0e0;
  font-size: 14px;
  text-align: center;
}

// 批量分片上传弹窗
.batch-upload {
  .batch-meta {
    margin-bottom: 10px;
    /deep/ .el-form-item__label { white-space: nowrap; padding-right: 6px; }
  }
  .batch-bar {
    display: flex; align-items: center; gap: 12px; margin-bottom: 12px;
    padding: 10px; background: #f5f7fa; border-radius: 4px;
    .batch-tip { font-size: 12px; color: #909399; }
  }
  .task-list { max-height: 340px; overflow-y: auto; }
  .task-row {
    padding: 10px 12px; margin-bottom: 8px; border: 1px solid #ebeef5; border-radius: 4px;
    .task-head { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; }
    .task-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; color: #303133; }
    .task-size { font-size: 12px; color: #909399; }
    .task-status {
      font-size: 12px; padding: 1px 8px; border-radius: 10px; background: #f4f4f5; color: #909399;
      &.st-2 { background: #ecf5ff; color: #409eff; }
      &.st-3 { background: #f0f9eb; color: #67c23a; }
      &.st-4 { background: #fdf6ec; color: #e6a23c; }
      &.st-5 { background: #fef0f0; color: #f56c6c; }
      &.st-6 { background: #f4f4f5; color: #909399; }
    }
    .task-actions { display: flex; align-items: center; gap: 4px; }
    .task-cancel-icon {
      display: inline-flex; align-items: center; justify-content: center;
      width: 22px; height: 22px; margin-left: 2px; border-radius: 50%;
      font-size: 14px; color: #909399; cursor: pointer; transition: all .15s;
      &:hover { background: #fef0f0; color: #f56c6c; }
    }
    .task-error { margin-top: 6px; font-size: 12px; color: #f56c6c; word-break: break-all; }
  }
  .batch-empty { padding: 40px 0; text-align: center; color: #c0c4cc; font-size: 13px; }
}
</style>
