window.__ModuleLoader__.load({
    id: 'dsh-pm',
    factory(require) {
        const React = require('react');
        const h = React.createElement;

        const inputStyle = {
            width: '100%',
            boxSizing: 'border-box',
            padding: '8px 10px',
            borderRadius: '6px',
            border: '1px solid var(--dsh-color-border, #555)',
            background: 'transparent',
            color: 'inherit',
            font: 'inherit',
        };
        const labelStyle = { display: 'block', margin: '14px 0 6px', fontWeight: 600 };
        const buttonStyle = {
            padding: '7px 14px',
            marginRight: '8px',
            borderRadius: '6px',
            border: '1px solid var(--dsh-color-border, #555)',
            background: 'var(--dsh-color-surface, transparent)',
            color: 'inherit',
            cursor: 'pointer',
        };

        function ConfigPage() {
            const [server, setServer] = React.useState('');
            const [token, setToken] = React.useState('');
            const [hasToken, setHasToken] = React.useState(false);
            const [clearToken, setClearToken] = React.useState(false);
            const [busy, setBusy] = React.useState(false);
            const [status, setStatus] = React.useState('');

            React.useEffect(() => {
                fetch('/plugins/pm/config')
                    .then((response) => response.json())
                    .then((data) => {
                        if (!data.ok) throw new Error(data.error || '读取失败');
                        setServer(data.server || '');
                        setHasToken(Boolean(data.hasToken));
                    })
                    .catch((error) => setStatus('读取配置失败: ' + String(error)));
            }, []);

            const save = async () => {
                setBusy(true);
                setStatus('');
                try {
                    const response = await fetch('/plugins/pm/config', {
                        method: 'POST',
                        headers: { 'content-type': 'application/json' },
                        body: JSON.stringify({
                            server,
                            token: token || undefined,
                            clearToken: clearToken || undefined,
                        }),
                    });
                    const data = await response.json();
                    if (!data.ok) throw new Error(data.error || '保存失败');
                    setHasToken(Boolean(data.hasToken));
                    setToken('');
                    setClearToken(false);
                    setStatus('已保存；工具下一次调用就会使用新地址，不需要重启。');
                } catch (error) {
                    setStatus('保存失败: ' + String(error));
                } finally {
                    setBusy(false);
                }
            };

            const test = async () => {
                setBusy(true);
                setStatus('');
                try {
                    const response = await fetch('/plugins/pm/config/test', {
                        method: 'POST',
                        headers: { 'content-type': 'application/json' },
                        body: JSON.stringify({ server, token: token || undefined }),
                    });
                    const data = await response.json();
                    if (!data.ok) throw new Error(data.error || '连接失败');
                    setStatus(`连接成功：${data.projects} 个项目` + (data.binding ? `，本会话绑定 ${data.binding}` : ''));
                } catch (error) {
                    setStatus('连接失败: ' + String(error));
                } finally {
                    setBusy(false);
                }
            };

            return h('div', { style: { maxWidth: '680px', padding: '4px 0 24px' } },
                h('h3', { style: { margin: '0 0 6px' } }, 'pm 连接配置'),
                h('p', { style: { opacity: 0.75, margin: '0 0 8px' } },
                    '保存到 ~/.pm/client.json（和 pm connect 相同）。插件每次调用都会读取这个文件，保存后立即生效，无需重启。'),
                h('label', { style: labelStyle }, 'pm 服务器地址'),
                h('input', {
                    style: inputStyle,
                    value: server,
                    placeholder: 'http://127.0.0.1:8787',
                    onChange: (event) => setServer(event.target.value),
                }),
                h('label', { style: labelStyle }, 'Token'),
                h('input', {
                    style: inputStyle,
                    type: 'password',
                    value: token,
                    placeholder: hasToken ? '已保存；留空保持不变' : 'Bearer token',
                    onChange: (event) => setToken(event.target.value),
                }),
                h('label', { style: { display: 'flex', gap: '8px', margin: '10px 0 0', alignItems: 'center' } },
                    h('input', {
                        type: 'checkbox',
                        checked: clearToken,
                        onChange: (event) => setClearToken(event.target.checked),
                    }),
                    '清除已保存的 token'),
                h('div', { style: { marginTop: '18px' } },
                    h('button', { style: buttonStyle, disabled: busy, onClick: save }, busy ? '处理中…' : '保存'),
                    h('button', { style: buttonStyle, disabled: busy, onClick: test }, '测试连接')),
                status ? h('p', { style: { marginTop: '12px', opacity: 0.9 } }, status) : null,
            );
        }

        return {
            inject: ['slots'],
            apply(ctx) {
                ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
                    name: 'plugins.row.config',
                    key: 'dsh-pm#pm',
                }, ConfigPage));
                ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
                    name: 'plugins.bundle.config',
                    key: 'dsh-pm',
                }, ConfigPage));
            },
        };
    },
});
