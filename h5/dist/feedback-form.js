const form = document.getElementById('feedback-form');
if (form) {
  const field = document.getElementById('feedback-message');
  const status = document.getElementById('feedback-status');
  const submit = form.querySelector('button[type="submit"]');
  const picker = document.getElementById('feedback-files');
  const add = document.getElementById('feedback-add');
  const list = document.getElementById('feedback-items');
  const count = document.getElementById('feedback-count');
  const progress = document.getElementById('feedback-progress');
  const limitMB = 200;
  const MB = 1024 * 1024;
  const files = [];
  const size = bytes => bytes < MB ? Math.ceil(bytes / 1024) + ' KB' : (bytes / MB).toFixed(1) + ' MB';
  const total = items => items.reduce((sum, file) => sum + file.size, 0);
  let sending = false;
  const show = (message, state = 'error') => {
    status.dataset.state = state;
    status.textContent = message;
  };
  function update() {
    count.textContent = files.length ? files.length + ' / 3 · ' + size(total(files)) : '选填';
    add.disabled = sending || files.length === 3;
    picker.disabled = field.readOnly = sending;
    for (const button of list.querySelectorAll('button')) button.disabled = sending;
    submit.setAttribute('aria-disabled', String(sending));
    submit.textContent = sending ? '正在发送…' : '发送反馈';
    if (!sending) progress.hidden = true;
  }
  function attach(file) {
    const video = file.type.startsWith('video/') || /\.(mp4|m4v|mov|webm)$/i.test(file.name);
    const row = document.createElement('li');
    const thumb = document.createElement('div');
    thumb.className = 'media-thumb';
    const media = document.createElement(video ? 'video' : 'img');
    if (video) {
      media.muted = media.playsInline = true;
      media.preload = 'metadata';
    } else media.alt = '';
    media.onerror = () => { thumb.textContent = video ? '视频' : '图片'; };
    const url = URL.createObjectURL(file);
    media.src = url + (video ? '#t=0.1' : '');
    thumb.append(media);
    const info = document.createElement('div');
    info.className = 'media-info';
    const name = document.createElement('span');
    name.textContent = file.name;
    const detail = document.createElement('small');
    detail.textContent = (video ? '视频 · ' : '图片 · ') + size(file.size);
    info.append(name, detail);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '移除';
    remove.setAttribute('aria-label', '移除 ' + file.name);
    remove.onclick = () => {
      if (sending) return;
      files.splice(files.indexOf(file), 1);
      URL.revokeObjectURL(url);
      row.remove();
      show('', 'idle');
      update();
    };
    row.append(thumb, info, remove);
    row.dataset.url = url;
    list.append(row);
    files.push(file);
  }
  add.onclick = () => picker.click();
  picker.onchange = () => {
    const chosen = Array.from(picker.files);
    picker.value = '';
    if (sending || !chosen.length) return;
    if (files.length + chosen.length > 3) return show('每条反馈最多添加 3 个文件，请重新选择。');
    if (chosen.some(f => !f.size)) return show('有文件为空，请重新选择。');
    if (chosen.some(f => !/\.(png|jpe?g|gif|webp|heic|heif|mp4|m4v|mov|webm)$/i.test(f.name) &&
      !/^(image\/(png|jpeg|gif|webp|heic|heif)|video\/(mp4|quicktime|webm|x-m4v))$/i.test(f.type))) {
      return show('暂不支持该格式，请选择 JPG、PNG、GIF、WebP、HEIC、HEIF 图片或 MP4、MOV、M4V、WebM 视频。');
    }
    if (total(files) + total(chosen) > limitMB * MB) return show('附件合计不能超过 ' + limitMB + ' MB，请压缩或剪短视频后重新选择。');
    chosen.forEach(attach);
    show('', 'idle');
    update();
  };

  function send(message) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', form.action);
      xhr.responseType = 'json';
      xhr.timeout = files.length ? 30 * 60 * 1000 : 30000;
      xhr.onload = () => resolve(xhr);
      xhr.onerror = xhr.onabort = xhr.ontimeout = reject;
      if (!files.length) {
        xhr.setRequestHeader('Content-Type', 'application/json');
        xhr.send(JSON.stringify({message}));
        return;
      }
      progress.value = 0;
      progress.hidden = false;
      xhr.upload.onprogress = event => {
        if (!event.lengthComputable) return;
        progress.value = Math.floor(100 * event.loaded / event.total);
        show(progress.value === 100 ? '正在保存反馈…' : '正在上传 ' + progress.value + '%，请保持页面打开。', 'sending');
      };
      // One bounded JSON line followed by the raw files, without paths or original names.
      const header = JSON.stringify({message, sizes: files.map(file => file.size)});
      xhr.send(new Blob([header, '\n', ...files], {type: 'application/octet-stream'}));
    });
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (sending) return;
    const message = field.value.trim();
    if (!message) {
      show('请填写反馈内容。');
      field.focus({preventScroll: true});
      return;
    }
    sending = true;
    update();
    show(files.length ? '准备上传，请保持页面打开。' : '正在发送…', 'sending');
    try {
      const xhr = await send(message);
      if (xhr.status === 201 && xhr.response?.result === 'saved') {
        field.value = '';
        for (const row of Array.from(list.children)) {
          URL.revokeObjectURL(row.dataset.url);
          row.remove();
        }
        show(files.length ? '反馈和 ' + files.length + ' 个附件已提交，谢谢你的建议！' : '反馈提交成功，谢谢你的建议！', 'success');
        files.length = 0;
      } else if (xhr.status === 429) show('提交频繁或上传繁忙，请稍后重试。');
      else if (xhr.status === 413) show('反馈过长或附件过大，请缩短内容或减小附件后重试。');
      else if (xhr.status === 415) show('附件格式不支持或文件损坏，请更换图片或视频后重试。');
      else if (xhr.status === 507) show('附件空间不足，请稍后重试，或移除附件后提交文字。');
      else throw new Error('unsaved');
    } catch {
      show('暂未确认发送成功，内容已保留。请检查网络后重试。');
    } finally {
      sending = false;
      update();
    }
  });
  submit.disabled = false;
  update();
}
