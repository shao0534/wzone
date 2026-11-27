import request from './request';

// 分页查询摄像头
export function getCameras(params) {
  return request.get('/camera', { params });
}

// 新增摄像头
export function createCamera(data) {
  return request.post('/camera', data);
}

// 修改摄像头
export function updateCamera(id, data) {
  return request.put(`/camera/${id}`, data);
}

// 删除摄像头
export function deleteCamera(id) {
  return request.delete(`/camera/${id}`);
}

// 链接摄像头生成视频(设置视频流地址)
export function linkVideo(id, videoUrl) {
  return request.post('/camera/link', { id, videoUrl });
}

// 获取播放视频地址(受 admin.playVideo 权限控制)
export function getCameraVideoUrl(id) {
  return request.get(`/camera/${encodeURIComponent(id)}/video-url`);
}

// 上传大视频生成离线摄像头(整包上传, 保留兼容小文件)
export function uploadVideo(formData, onProgress) {
  return request.post('/camera/upload', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
    onUploadProgress: (e) => {
      if (onProgress && e.total) onProgress(Math.round((e.loaded / e.total) * 100));
    },
  });
}

// ---- 分片上传接口(大文件批量上传/秒传/断点续传) ----

// 秒传/断点检查
export function checkUpload(data) {
  return request.post('/upload/check', data);
}

// 上传单片
export function uploadChunk({ uploadId, index, chunkHash, chunk }) {
  const fd = new FormData();
  fd.append('uploadId', uploadId);
  fd.append('index', String(index));
  if (chunkHash) fd.append('chunkHash', chunkHash);
  fd.append('chunk', chunk, `${index}.part`);
  return request.post('/upload/chunk', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
}

// 合并分片为视频文件(只上传, 不生成摄像头)
export function finalizeUpload(data) {
  return request.post('/upload/finalize', data, { timeout: 300000 });
}

// 上传完成后批量创建离线摄像头
export function batchCreateCameras(items) {
  return request.post('/upload/batch-create', { items }, { timeout: 300000 });
}

// 合并分片并生成摄像头(旧流程保留)
export function mergeUpload(data) {
  return request.post('/upload/merge', data, { timeout: 300000 });
}

// 取消上传
export function cancelUpload(data) {
  return request.post('/upload/cancel', data);
}

// 暂停/继续
export function pauseUpload(uploadId, paused) {
  return request.post('/upload/pause', { uploadId, paused });
}

// 状态查询(WS 断线兜底)
export function getUploadStatus(uploadId) {
  return request.get(`/upload/status/${encodeURIComponent(uploadId)}`);
}

// 全量 hash 回填
export function backfillHash(uploadId, fullHash) {
  return request.post('/upload/hash', { uploadId, fullHash });
}
