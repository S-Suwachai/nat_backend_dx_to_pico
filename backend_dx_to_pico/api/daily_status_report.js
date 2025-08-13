const express = require("express");
const router = express.Router();
const schedule = require("node-schedule");
const dbms = require("../instance/mc_instance");
const moment = require("moment");

const getDailyStatusReport = async (dateQuery) => {
    dateToday = dateQuery;
    dateTomorrow = moment(dateToday).add(1, "days").format("YYYY-MM-DD");

    try {
        const response = await dbms.query(
            `
                DECLARE @start_date DATETIME = '${dateToday} 07:00:00';
                DECLARE @end_date DATETIME = '${dateTomorrow} 07:00:00';
                DECLARE @start_date_p1 DATETIME = DATEADD(HOUR, -2, @start_date);	-- เวลาที่ต้องการลบไป 2hr เพื่อดึง alarm ตัวก่อนหน้า --
                DECLARE @end_date_p1 DATETIME = DATEADD(HOUR, 2, @end_date);		-- เวลาที่ต้องการบวกไป 2hr เพื่อดึง alarm ตัวหลัง --

                WITH [base_alarm] AS (
                    -- เรียก data ทั้งหมด ก่อนและหลัง 1hr --
                    SELECT
                        [mc_no],
                        [process],
                        CAST(CONVERT(VARCHAR(19), [occurred], 120) AS DATETIME) AS [occurred],	-- ปัดเศษมิลิวินาทีออก --
                        [alarm],
                        CASE
                            WHEN RIGHT([alarm], 1) = '_' THEN LEFT([alarm], LEN([alarm]) - 1)
                            ELSE [alarm]
                        END AS [alarm_base],
                        CASE
                            WHEN RIGHT([alarm], 1) = '_' THEN 'after'
                            ELSE 'before'
                        END AS [alarm_type]
                    FROM [nat_mc_gd_ir].[dbo].[DATA_ALARMLIS_GD]
                    WHERE [occurred] BETWEEN @start_date_p1 AND @end_date_p1
                ),
                [with_pairing] AS (
                    -- จับคู่ alarm กับ alarm_ --
                    SELECT *,
                        LEAD([occurred]) OVER (PARTITION BY [mc_no], [alarm_base] ORDER BY [occurred]) AS [occurred_next],
                        LEAD([alarm_type]) OVER (PARTITION BY [mc_no], [alarm_base] ORDER BY [occurred]) AS [next_type]
                    FROM [base_alarm]
                ),
                [paired_alarms] AS (
                    -- filter เฉพาะตัวที่มี alarm , alarm_ และ check ตัว alarm ที่เกิดซ้อนอยู่ใน alarm อีกตัว --
                    SELECT
                        [mc_no],
                        [process],
                        [alarm_base],
                        [occurred] AS [occurred_start],
                        [occurred_next] AS [occurred_end]
                    FROM [with_pairing]
                    WHERE [alarm_type] = 'before' AND [next_type] = 'after'
                ),
                [with_max_prev] AS (
                    SELECT *,
                        MAX([occurred_end]) OVER (
                            PARTITION BY [mc_no]
                            ORDER BY [occurred_start]
                            ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
                        ) AS [max_prev_end]
                    FROM [paired_alarms]
                ),
                [check_duplicate] AS (
                    SELECT
                        [mc_no],
                        [process],
                        [alarm_base],
                        [occurred_start],
                        [occurred_end],
                        CASE
                            WHEN [max_prev_end] IS NOT NULL AND [occurred_end] <= [max_prev_end] THEN 1
                            ELSE 0
                        END AS [duplicate]
                    FROM [with_max_prev]
                ),
                [clamped_alarms] AS (
                    -- ตัดตัวที่เป็น alarm ซ้อนใน alarm อีกตัวออกและเพิ่มเวลาก่อนและหลังเพื่อคำนวณ --
                    SELECT
                        [mc_no],
                        [process],
                        [alarm_base],
                        [occurred_start],
                        [occurred_end],
                        LAG([alarm_base]) OVER (PARTITION BY [mc_no] ORDER BY [occurred_end]) AS [previous_alarm],
                        LAG([occurred_end]) OVER (PARTITION BY [mc_no] ORDER BY [occurred_end]) AS [previous_occurred],
                        DATEDIFF(SECOND, LAG([occurred_end]) OVER (PARTITION BY [mc_no] ORDER BY [occurred_end]), [occurred_start]) AS [previous_gap_seconds],
                        LEAD([alarm_base]) OVER (PARTITION BY [mc_no] ORDER BY [occurred_start]) AS [next_alarm],
                        LEAD([occurred_start]) OVER (PARTITION BY [mc_no] ORDER BY [occurred_start]) AS [next_occurred],
                        DATEDIFF(SECOND, [occurred_end], LEAD([occurred_start]) OVER (PARTITION BY [mc_no] ORDER BY [occurred_start])) AS [next_gap_seconds]
                    FROM [check_duplicate]
                    WHERE [duplicate] = 0
                ),
                [edit_occurred] AS (
                    -- filter เอาเฉพาะเวลาที่ต้องการ , ถ้า alarm = mc_run แล้วเวลาซ้อนกับ alarm ตัวอื่นจะตัดเวลา alarm ตัวนั้นออก , ถ้าเป็น alarm1 เหลื่อม alarm2 จะตัดเวลา alarm1 ออกตามที่เหลื่อม --
                    SELECT
                        *,
                        CASE
                            WHEN [previous_gap_seconds] < 0 AND [previous_alarm] = 'mc_run' THEN [previous_occurred]
                            WHEN [previous_gap_seconds] < 0 THEN [previous_occurred]
                            ELSE [occurred_start]
                        END AS [new_occurred_start]
                    FROM [clamped_alarms]
                ),
                [insert_stop] AS (
                    -- เพิ่มเวลา STOP เข้าไปแทนที่ช่วงเวลาที่ไม่มี alarm --
                    SELECT
                        [mc_no],
                        [process],
                        'STOP' AS [alarm_base],
                        [occurred_end] AS [occurred_start],
                        [next_occurred] AS [occurred_end]
                    FROM [edit_occurred]
                    WHERE [next_gap_seconds] > 0
                ),
                [combine_result] AS (
                    -- รวม alarm ทั้งหมดกับ STOP เข้าด้วยกัน --
                    SELECT UPPER([mc_no]) AS [mc_no], UPPER([process]) AS [process], UPPER([alarm_base]) AS [alarm_base], [new_occurred_start] AS [occurred_start], [occurred_end] FROM [edit_occurred]
                    UNION ALL
                    SELECT UPPER([mc_no]) AS [mc_no], UPPER([process]) AS [process], UPPER([alarm_base]) AS [alarm_base], [occurred_start], [occurred_end] FROM [insert_stop]
                ),
                [edit_time_result] AS (
                    -- ปัดเวลาให้เท่ากับเวลาที่ต้องการ --
                    SELECT
                        [mc_no],
                        [process],
                        [alarm_base],
                        CASE 
                            WHEN [occurred_start] < @start_date THEN CAST(@start_date AS datetime)	-- ปัดเวลาหัวให้เท่ากับเวลาที่ต้องการ --
                            ELSE [occurred_start]
                        END AS [occurred_start],
                        CASE 
                            WHEN [occurred_end] > @end_date THEN CAST(@end_date AS datetime)	-- ปัดเวลาท้ายให้เท่ากับเวลาที่ต้องการ --
                            ELSE [occurred_end]
                        END AS [occurred_end]
                    FROM [combine_result]
                ),
                [filter_result] AS (
                    -- หลังปัดเวลาเสร็จ filter เอาข้อมูลที่เวลาผิดทิ้ง --
                    SELECT * FROM [edit_time_result]
                    WHERE
                        [occurred_end] > [occurred_start]
                ),
                [summary_alarm] AS (
                    -- query สำหรับเตรียม data เข้า PICO --
                    SELECT
                        *,
                        CASE 
                            WHEN DATEPART(HOUR, [occurred_start]) < 7 THEN 
                                CONVERT(date, DATEADD(DAY, -1, [occurred_start]))
                            ELSE 
                                CONVERT(date, [occurred_start])
                        END AS [date],
                        CASE 
                            WHEN CONVERT(TIME, [occurred_start]) BETWEEN '07:00:00' AND '18:59:59' THEN 'M'
                            ELSE 'N'
                        END AS [shift_mn],
                        DATEDIFF(SECOND, [occurred_start], [occurred_end]) AS [duration_seconds]
                    FROM [filter_result]
                )

                -- Pattern data PICO --
                SELECT
                    [date] AS [operation_day]
                    ,'true' AS [is_operation_day]
                    ,UPPER([process]) AS [process]
                    ,UPPER(RIGHT([mc_no], 1)) AS [line_name]
                    ,UPPER([mc_no]) AS [machine_name]
                    ,[alarm_base] AS [status_name]
                    ,SUM([duration_seconds]) AS [daily_duration]
                    ,COUNT([alarm_base]) AS [daily_count]
                    ,SUM(CASE WHEN [shift_mn] = 'M' OR [shift_mn] = 'A' THEN [duration_seconds] ELSE 0 END) AS [shift1_duration]
                    ,SUM(CASE WHEN [shift_mn] = 'M' OR [shift_mn] = 'A' THEN 1 ELSE 0 END) AS [shift1_count]
                    ,SUM(CASE WHEN [shift_mn] = 'N' OR [shift_mn] = 'B' THEN [duration_seconds] ELSE 0 END) AS [shift2_duration]
                    ,SUM(CASE WHEN [shift_mn] = 'N' OR [shift_mn] = 'B' THEN 1 ELSE 0 END) AS [shift2_count]
                    ,SUM(CASE WHEN [shift_mn] = 'C' THEN [duration_seconds] ELSE 0 END) AS [shift3_duration]
                    ,SUM(CASE WHEN [shift_mn] = 'C' THEN 1 ELSE 0 END) AS [shift3_count]
                FROM [summary_alarm]
                GROUP BY
                    [mc_no]
                    ,[process]
                    ,[date]
                    ,[alarm_base]

                ORDER BY [operation_day], [machine_name], [status_name]
            `
        );
        if (response[1] > 0) {
            const mcData = response[0];

            for (let i = 0; i < mcData.length; i++) {
                const checkDataSql = await dbms.query(
                    `
                        SELECT
                            [operation_day]
                            ,[is_operation_day]
                            ,[process]
                            ,[line_name]
                            ,[machine_name]
                            ,[status_name]
                            ,[daily_duration_s]
                            ,[daily_count]
                            ,[shift1_duration_s]
                            ,[shift1_count]
                            ,[shift2_duration_s]
                            ,[shift2_count]
                            ,[shift3_duration_s]
                            ,[shift3_count]
                        FROM [NAT_DX_TO_PICO].[dbo].[GD2ND_DAILY_STATUS_REPORT]
                        WHERE
                            [machine_name] = '${mcData[i].machine_name}'
                            AND [operation_day] = '${mcData[i].operation_day}'
                            AND [status_name] = '${mcData[i].status_name}'
                    `
                );
                if (checkDataSql[1] === 0) {
                    await dbms.query(
                        `
                            DELETE [NAT_DX_TO_PICO].[dbo].[GD2ND_DAILY_STATUS_REPORT]
                            WHERE
                                [machine_name] = '${mcData[i].machine_name}'
                                AND [operation_day] = '${mcData[i].operation_day}'
                                AND [status_name] = '${mcData[i].status_name}'
                        `
                    );
                    await dbms.query(
                        `
                            INSERT INTO [NAT_DX_TO_PICO].[dbo].[GD2ND_DAILY_STATUS_REPORT]
                            (
                                [operation_day]
                                ,[is_operation_day]
                                ,[process]
                                ,[line_name]
                                ,[machine_name]
                                ,[status_name]
                                ,[daily_duration_s]
                                ,[daily_count]
                                ,[shift1_duration_s]
                                ,[shift1_count]
                                ,[shift2_duration_s]
                                ,[shift2_count]
                                ,[shift3_duration_s]
                                ,[shift3_count]
                                ,[registered_at]
                            )
                            VALUES
                            (
                                '${mcData[i].operation_day}'
                                ,'${mcData[i].is_operation_day}'
                                ,'${mcData[i].process}'
                                ,'${mcData[i].line_name}'
                                ,'${mcData[i].machine_name}'
                                ,'${mcData[i].status_name}'
                                ,${mcData[i].daily_duration}
                                ,${mcData[i].daily_count}
                                ,${mcData[i].shift1_duration}
                                ,${mcData[i].shift1_count}
                                ,${mcData[i].shift2_duration}
                                ,${mcData[i].shift2_count}
                                ,${mcData[i].shift3_duration}
                                ,${mcData[i].shift3_count}
                                ,'${moment().format("YYYY-MM-DD HH:mm:ss")}'
                            )
                        `
                    );
                }
            }

            return mcData;
        } else {
            return {
                success: false,
                message: "Can't update data",
                error: error.message,
            };
        }
    } catch (error) {
        console.error(error);
        return {
            success: false,
            message: "Can't update data",
            error: error.message,
        };
    }
};

router.post("/getDailyStatusReport", async (req, res) => {
    let { dateQuery } = req.body;

    if (!dateQuery) {
        let hours = moment().format("HH");
        if (hours <= 7) {
            dateQuery = moment().subtract(1, "days").format("YYYY-MM-DD");
        } else {
            dateQuery = moment().format("YYYY-MM-DD");
        }
    }

    let dataDailyStatusReport = await getDailyStatusReport(dateQuery);

    res.json({
        success: true,
        message: "Update database summary finish",
        dataDailyStatusReport,
    });
});

//                              ┌───────────── นาที (0)
//                              │ ┌─────────── ชั่วโมง (7 => 07:00)
//                              │ │ ┌───────── วันของเดือน (* => ทุกวัน)
//                              │ │ │ ┌─────── เดือน (* => ทุกเดือน)
//                              │ │ │ │ ┌───── วันของสัปดาห์ (* => ทุกวันในสัปดาห์)
let job = schedule.scheduleJob("0 7 * * *", async () => {
    let dateToday;
    let hours = moment().format("HH");
    if (hours <= 7) {
        dateToday = moment().subtract(1, "days").format("YYYY-MM-DD");
    } else {
        dateToday = moment().format("YYYY-MM-DD");
    }

    let dataDailyStatusReport = await getDailyStatusReport(dateToday);
    console.log("Running task at:", moment().format("YYYY-MM-DD HH:mm:ss"));
    console.log(dataDailyStatusReport);
});

module.exports = router;
