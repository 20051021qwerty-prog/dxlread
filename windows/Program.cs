using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace DxlRead
{
    public static class Program
    {
        private const string MutexName = "Local\\dxlread_SingleInstance_Mutex_v1";
        private const string PipeName = "dxlread_SingleInstance_Pipe_v1";

        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [DllImport("user32.dll")]
        private static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);

        private static readonly IntPtr DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = new IntPtr(-4);

        [STAThread]
        public static void Main(string[] args)
        {
            // 构建期辅助命令：生成 dxlread.ico 供 csc /win32icon 嵌入
            if (args != null && args.Length == 2 && args[0] == "--gen-icon")
            {
                AppIcon.SaveIcoFile(args[1]);
                return;
            }

            EnableHighDpi();

            bool createdNew;
            using (Mutex mutex = new Mutex(true, MutexName, out createdNew))
            {
                if (!createdNew)
                {
                    // 已有实例运行：把双击传入的新文件路径通过命名管道发送给已有窗口新建标签页
                    ForwardArgsToExistingInstance(args);
                    return;
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);

                MainForm form = new MainForm(args);
                CancellationTokenSource cts = new CancellationTokenSource();
                Thread pipeThread = new Thread(delegate()
                {
                    RunPipeServer(form, cts.Token);
                });
                pipeThread.IsBackground = true;
                pipeThread.Start();

                try
                {
                    Application.Run(form);
                }
                finally
                {
                    cts.Cancel();
                }
            }
        }

        private static void EnableHighDpi()
        {
            try
            {
                if (!SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2))
                {
                    SetProcessDPIAware();
                }
            }
            catch
            {
                try { SetProcessDPIAware(); } catch { }
            }
        }

        private static void ForwardArgsToExistingInstance(string[] args)
        {
            try
            {
                List<string> fullPaths = new List<string>();
                if (args != null)
                {
                    for (int i = 0; i < args.Length; i++)
                    {
                        if (!string.IsNullOrWhiteSpace(args[i]))
                        {
                            try { fullPaths.Add(Path.GetFullPath(args[i])); }
                            catch { fullPaths.Add(args[i]); }
                        }
                    }
                }

                string json = ConfigStore.CreateSerializer().Serialize(fullPaths);
                byte[] data = Encoding.UTF8.GetBytes(json);

                using (NamedPipeClientStream client = new NamedPipeClientStream(".", PipeName, PipeDirection.Out))
                {
                    client.Connect(1500);
                    client.Write(data, 0, data.Length);
                    client.Flush();
                }
            }
            catch
            {
            }
        }

        private static void RunPipeServer(MainForm form, CancellationToken token)
        {
            while (!token.IsCancellationRequested)
            {
                try
                {
                    using (NamedPipeServerStream server = new NamedPipeServerStream(PipeName, PipeDirection.In, 1))
                    {
                        server.WaitForConnection();
                        using (StreamReader sr = new StreamReader(server, Encoding.UTF8))
                        {
                            string json = sr.ReadToEnd();
                            if (!string.IsNullOrEmpty(json))
                            {
                                JavaScriptSerializer serializer = ConfigStore.CreateSerializer();
                                List<string> paths = serializer.Deserialize<List<string>>(json);
                                form.ReceiveExternalPaths(paths != null ? paths.ToArray() : new string[0]);
                            }
                            else
                            {
                                form.ReceiveExternalPaths(new string[0]);
                            }
                        }
                    }
                }
                catch
                {
                    if (token.IsCancellationRequested) break;
                    Thread.Sleep(200);
                }
            }
        }
    }
}
