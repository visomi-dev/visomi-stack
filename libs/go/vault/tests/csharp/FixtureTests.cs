using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using Xunit;

namespace VaultConformance;

public sealed class FixtureTests
{
    private const string Library = "vault";

    static FixtureTests()
    {
        NativeLibrary.SetDllImportResolver(typeof(FixtureTests).Assembly, (name, _, _) =>
            name == Library
                ? NativeLibrary.Load(Environment.GetEnvironmentVariable("VAULT_LIBRARY")
                    ?? throw new InvalidOperationException("VAULT_LIBRARY is required"))
                : IntPtr.Zero);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct VaultResult
    {
        internal IntPtr Data;
        internal nuint Length;
        internal IntPtr Error;
    }

    [DllImport(Library, CallingConvention = CallingConvention.Cdecl)]
    private static extern nuint VaultNew();

    [DllImport(Library, CallingConvention = CallingConvention.Cdecl)]
    private static extern int VaultClose(nuint handle);

    [DllImport(Library, CallingConvention = CallingConvention.Cdecl)]
    private static extern void VaultCheckFixture(byte[] name, nuint nameLength, byte[] input, nuint inputLength, out VaultResult result);

    [DllImport(Library, CallingConvention = CallingConvention.Cdecl)]
    private static extern void VaultInvoke(nuint handle, byte[] name, nuint nameLength, byte[] input, nuint inputLength, out VaultResult result);

    [DllImport(Library, CallingConvention = CallingConvention.Cdecl)]
    private static extern void VaultFree(ref VaultResult result);

    [Fact]
    public void AllFixtures()
    {
        var expected = new Dictionary<string, int>
        {
            ["crypto-v1.json"] = 2,
            ["data-matrix-v1.json"] = 7,
            ["devices-v1.json"] = 2,
            ["devices-history-v1.json"] = 3,
            ["pin-v1.json"] = 1,
            ["negative-v1.json"] = 19,
            ["checkpoint-v1.json"] = 7,
            ["sync-v1.json"] = 44,
        };
        var root = Environment.GetEnvironmentVariable("VAULT_FIXTURES")
            ?? throw new InvalidOperationException("VAULT_FIXTURES is required");
        var files = Directory.GetFiles(root, "*.json")
            .ToDictionary(path => Path.GetFileName(path), File.ReadAllBytes);
        Assert.Equal(expected.Keys.Order(), files.Keys.Order());

        var bundle = JsonSerializer.SerializeToUtf8Bytes(files);
        var count = 0;
        foreach (var (name, cases) in expected)
        {
            var label = Encoding.UTF8.GetBytes(name);
            VaultCheckFixture(label, (nuint)label.Length, bundle, (nuint)bundle.Length, out var result);
            try
            {
                Assert.True(result.Error == IntPtr.Zero, Marshal.PtrToStringUTF8(result.Error));
                var bytes = new byte[checked((int)result.Length)];
                Marshal.Copy(result.Data, bytes, 0, bytes.Length);
                Assert.Equal(cases.ToString(CultureInfo.InvariantCulture), Encoding.UTF8.GetString(bytes));
                count++;
            }
            finally
            {
                VaultFree(ref result);
            }
        }
        Assert.Equal(8, count);
    }

    [Fact]
    public void ProductionAbiReportsErrorAndReleasesResult()
    {
        var handle = VaultNew();
        Assert.NotEqual((nuint)0, handle);
        try
        {
            var operation = Encoding.UTF8.GetBytes("deserialize");
            var input = Encoding.UTF8.GetBytes("{}");
            VaultInvoke(handle, operation, (nuint)operation.Length, input, (nuint)input.Length, out var result);
            try
            {
                Assert.Equal("malformed", Marshal.PtrToStringUTF8(result.Error));
                Assert.Equal(IntPtr.Zero, result.Data);
                Assert.Equal((nuint)0, result.Length);
            }
            finally
            {
                VaultFree(ref result);
            }
            Assert.Equal(IntPtr.Zero, result.Error);
        }
        finally
        {
            Assert.Equal(1, VaultClose(handle));
        }
    }
}
