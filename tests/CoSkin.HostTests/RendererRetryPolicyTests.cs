using CoSkin;

internal static class RendererRetryPolicyTests
{
    internal static void Run(Action<bool, string> check)
    {
        check(RendererRetryPolicy.Delay(1) == TimeSpan.Zero, "한 번 늦은 응답은 다음 2초 스캔에서 바로 재시도");
        check(RendererRetryPolicy.Delay(2) == TimeSpan.Zero, "두 번 연속 늦어도 창을 연결 대상에서 빼지 않음");
        check(RendererRetryPolicy.Delay(3) == TimeSpan.FromSeconds(5), "세 번 연속부터 5초 대기");
        check(RendererRetryPolicy.Delay(4) == TimeSpan.FromSeconds(10), "연속 실패마다 대기 시간 증가");
        check(RendererRetryPolicy.Delay(50) == RendererRetryPolicy.Maximum, "대기 시간 상한 30초");
        var misses = new Dictionary<string, int>();
        var now = DateTimeOffset.UnixEpoch;
        check(RendererRetryPolicy.RecordMiss(misses, "1", now) == now, "첫 실패 기록은 즉시 재시도 시각");
        RendererRetryPolicy.RecordMiss(misses, "1", now);
        check(RendererRetryPolicy.RecordMiss(misses, "1", now) == now.AddSeconds(5) && misses["1"] == 3, "창별 연속 실패 횟수 누적");
        check(!misses.ContainsKey("2"), "다른 창의 실패 횟수와 분리");
    }
}
