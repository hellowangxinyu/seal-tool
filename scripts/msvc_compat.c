/* MSVC C++ 运行时兼容 shim：为 mingw ld 静态链接 WebView2LoaderStatic.lib 补齐符号 */
#include <stdint.h>
#include <stdlib.h>
#include <windows.h>

/* operator new[](unsigned __int64) */
void* msvc_new_arr(uint64_t n) __asm__("\"??_U@YAPEAX_K@Z\"");
void* msvc_new_arr(uint64_t n) { return malloc(n ? n : 1); }

/* operator delete[](void *) */
void msvc_del_arr(void* p) __asm__("\"??_V@YAXPEAX@Z\"");
void msvc_del_arr(void* p) { free(p); }

/* operator new(unsigned __int64, std::nothrow_t const&) */
void* msvc_new_nothrow(uint64_t n, const void* nt) __asm__("\"??2@YAPEAX_KAEBUnothrow_t@std@@@Z\"");
void* msvc_new_nothrow(uint64_t n, const void* nt) { (void)nt; return malloc(n ? n : 1); }

/* operator delete(void *, unsigned __int64) */
void msvc_del_sized(void* p, uint64_t n) __asm__("\"??3@YAXPEAX_K@Z\"");
void msvc_del_sized(void* p, uint64_t n) { (void)n; free(p); }

/* std::nothrow（nothrow_t 为空类型，占 1 字节即可） */
const char msvc_nothrow_obj[1] __asm__("\"?nothrow@std@@3Unothrow_t@1@B\"");

/* MSVC magic-statics 守卫（Wine 兼容语义）：
 * pOnce: 0=未初始化, -1=初始化中, >0=已完成(tid)
 * 快路径（调用点生成代码）：pOnce != 0 即跳过 */
__int64 _Init_thread_epoch = 0;

int _Init_thread_header(int* const pOnce)
{
    LONG prev = InterlockedCompareExchange((LONG*)pOnce, -1, 0);
    if (prev == 0)
        return 1; /* 由本线程执行构造，随后须调 _Init_thread_footer */
    while (*(volatile int*)pOnce == -1)
        Sleep(1);
    return 0;
}

void _Init_thread_footer(int* const pOnce, int const tid)
{
    MemoryBarrier();
    *pOnce = tid ? tid : 1;
    _Init_thread_epoch++;
}
